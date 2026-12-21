import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  CHAT_CHANNEL_PLUGIN_API_VERSION,
  chatChannelOutboundSendResultSchema,
  chatChannelInitializeParamsSchema,
  chatChannelTestResultSchema,
  type BotConfig,
  type BotOutboundMessage,
  type BotProvider,
  type BotProviderCallbackResult,
  type BotRuntimeInfo,
  type BotsConfigFile,
  type ChatChannelPluginConfigValue,
  type ChatChannelPluginManifest,
  type ChatChannelStatusNotification,
} from "@zcode/shared";
import type { ICredentialService } from "#src/credential/credential.js";
import {
  acquireBotChannelPluginLock,
  createBotConnectionFingerprint,
  createLatestRuntimeRefreshQueue,
  getBotPollingRetryDelayMs,
  waitFor,
  type BotRuntimeLogger,
  type BotRuntimeStatusSink,
} from "../channelRuntime.js";
import {
  findChatChannelPlugin,
  ensureChatChannelDataDir,
  validateChatChannelPluginConfig,
} from "./manifest.js";
import {
  AdapterRequestError,
  createAdapterProcess,
  type AdapterProcess,
} from "./adapterProcess.js";

const INITIALIZE_TIMEOUT_MS = 10_000;
const TEST_TIMEOUT_MS = 15_000;
const OUTBOUND_SEND_TIMEOUT_MS = 30_000;
const RETRY_DELAYS_MS = [0, 500, 1_500] as const;
const RETRYABLE_SEND_ERROR_CODES = new Set([-32000]);

async function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function initializeAdapter(
  process: AdapterProcess,
  params: {
    botId: string;
    pluginId: string;
    config: Record<string, ChatChannelPluginConfigValue>;
    secrets: Record<string, string>;
    dataPath: string;
    locale: string;
  },
): Promise<void> {
  const validated = chatChannelInitializeParamsSchema.parse({
    apiVersion: CHAT_CHANNEL_PLUGIN_API_VERSION,
    pluginId: params.pluginId,
    connectionId: params.botId,
    config: params.config,
    secrets: params.secrets,
    dataPath: params.dataPath,
    locale: params.locale,
  });
  const result = await process.request("initialize", validated, INITIALIZE_TIMEOUT_MS);
  if (!result || typeof result !== "object" || (result as { ok?: unknown }).ok !== true) {
    throw new Error("渠道插件 initialize 未返回 { ok: true }");
  }
}

function mapPluginStatus(
  status: ChatChannelStatusNotification["status"],
): BotRuntimeInfo["status"] {
  if (status === "connected") return "connected";
  if (status === "error") return "error";
  if (status === "disconnected") return "idle";
  return "polling";
}

export async function loadPluginSecrets(
  credentialService: Pick<ICredentialService, "load">,
  bot: Pick<BotConfig, "credentialRef">,
): Promise<Record<string, string>> {
  if (!bot.credentialRef) return {};
  const raw = await credentialService.load(bot.credentialRef);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("密钥数据格式不是对象");
    }
    const secrets: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value.length > 0) {
        secrets[key] = value;
      }
    }
    return secrets;
  } catch (error) {
    throw new Error(
      `读取渠道插件密钥失败：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export interface BotChannelPluginRuntimeDeps {
  credentialService: Pick<ICredentialService, "load">;
  readConfig(): Promise<BotsConfigFile>;
  processProviderCallback(
    provider: BotProvider,
    payload: unknown,
  ): Promise<BotProviderCallbackResult>;
  statusSink: BotRuntimeStatusSink;
  logger: BotRuntimeLogger;
  runBackgroundTasks?: boolean;
  locale?: () => string;
}

interface RuntimeEntry {
  botId: string;
  pluginId: string;
  fingerprint: string;
  controller: AbortController;
  done: Promise<void>;
  process: AdapterProcess | null;
}

export interface BotChannelPluginRuntime {
  refresh(config?: BotsConfigFile): Promise<void>;
  scheduleRefresh(config?: BotsConfigFile): void;
  stopBot(botId: string): void;
  send(bot: BotConfig, message: BotOutboundMessage): Promise<void>;
  testBot(bot: BotConfig): Promise<{ ok: boolean; message: string }>;
  testDraft(params: {
    pluginId: string;
    pluginConfig?: Record<string, ChatChannelPluginConfigValue>;
    pluginSecrets?: Record<string, string>;
  }): Promise<{ ok: boolean; message: string }>;
  dispose(): Promise<void>;
}

export function createBotChannelPluginRuntime(
  deps: BotChannelPluginRuntimeDeps,
): BotChannelPluginRuntime {
  const entries = new Map<string, RuntimeEntry>();
  const refreshQueue = createLatestRuntimeRefreshQueue();
  let disposed = false;
  const locale = () => deps.locale?.() || "zh-CN";

  const setStatus = (
    bot: Pick<BotConfig, "id" | "provider">,
    status: BotRuntimeInfo["status"],
    message?: string,
  ) => {
    deps.statusSink.setRuntimeStatus({
      botId: bot.id,
      provider: bot.provider,
      status,
      ...(message ? { message } : {}),
    });
  };

  async function computeFingerprint(
    bot: BotConfig,
    manifest: ChatChannelPluginManifest | undefined,
    secrets: Record<string, string>,
  ): Promise<string> {
    return createBotConnectionFingerprint([
      bot.provider,
      bot.pluginId ?? "",
      manifest?.id ?? "",
      manifest?.version ?? "",
      manifest ? JSON.stringify(manifest.command) : "",
      JSON.stringify(bot.pluginConfig ?? {}),
      JSON.stringify(secrets),
      bot.providerUserId ?? "",
      bot.enabled ? "1" : "0",
    ]);
  }

  async function runBot(
    bot: BotConfig,
    pluginDir: string,
    manifest: ChatChannelPluginManifest,
    config: Record<string, ChatChannelPluginConfigValue>,
    secrets: Record<string, string>,
    entry: RuntimeEntry,
    signal: AbortSignal,
  ): Promise<void> {
    const pluginId = manifest.id;
    let consecutiveFailures = 0;
    while (!signal.aborted) {
      let lock: Awaited<ReturnType<typeof acquireBotChannelPluginLock>> = null;
      try {
        lock = await acquireBotChannelPluginLock(pluginId, bot.id);
      } catch (error) {
        deps.logger.warn(
          undefined,
          `渠道插件获取运行锁失败 bot=${bot.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (!lock) {
        if (!signal.aborted) {
          setStatus(bot, "idle", "此渠道插件正在由其他 ZCode 窗口处理");
          await waitFor(10_000, signal);
        }
        continue;
      }
      let process: AdapterProcess | null = null;
      try {
        const dataPath = await ensureChatChannelDataDir(bot.id);
        setStatus(bot, "polling", "渠道适配器连接中");
        process = createAdapterProcess({
          botId: bot.id,
          pluginId,
          pluginDir,
          manifest,
          config,
          secrets,
          dataPath,
          locale: locale(),
          onInboundMessage: async (params) => {
            await deps.processProviderCallback(bot.provider, { botId: bot.id, message: params });
          },
          onStatus: (status) => {
            if (status.status === "connected") consecutiveFailures = 0;
            setStatus(bot, mapPluginStatus(status.status), status.message);
          },
          onLog: (level, message, data) => {
            const text = data ? `${message} ${data}` : message;
            if (level === "debug") deps.logger.debug(undefined, `[plugin:${pluginId}] ${text}`);
            else if (level === "info") deps.logger.info(undefined, `[plugin:${pluginId}] ${text}`);
            else deps.logger.warn(undefined, `[plugin:${pluginId}] ${text}`);
          },
        });
        entry.process = process;
        await initializeAdapter(process, {
          botId: bot.id,
          pluginId,
          config,
          secrets,
          dataPath,
          locale: locale(),
        });
        await process.closed;
        if (signal.aborted) break;
        consecutiveFailures += 1;
        setStatus(bot, "error", "渠道适配器进程已退出，正在重试");
        const retryDelayMs = getBotPollingRetryDelayMs(consecutiveFailures);
        deps.logger.warn(
          undefined,
          `渠道插件进程退出 bot=${bot.id} plugin=${pluginId} failures=${consecutiveFailures} retryInMs=${retryDelayMs}`,
        );
        await waitFor(retryDelayMs, signal);
      } catch (error) {
        if (signal.aborted) break;
        consecutiveFailures += 1;
        const retryDelayMs = getBotPollingRetryDelayMs(consecutiveFailures);
        const message = error instanceof Error ? error.message : String(error);
        deps.logger.warn(
          undefined,
          `渠道插件启动失败 bot=${bot.id} plugin=${pluginId} failures=${consecutiveFailures} retryInMs=${retryDelayMs}: ${message}`,
        );
        setStatus(bot, "error", message);
        if (process) {
          await process.shutdown().catch(() => undefined);
          entry.process = null;
        }
        await waitFor(retryDelayMs, signal);
      } finally {
        if (process) {
          await process.shutdown().catch(() => undefined);
          if (entry.process === process) entry.process = null;
        }
        await lock?.release().catch(() => undefined);
      }
    }
  }

  async function refreshReconcile(
    config: BotsConfigFile,
    isLatest: () => boolean = () => true,
  ): Promise<void> {
    if (disposed || !isLatest()) return;
    const desired = new Map<
      string,
      {
        bot: BotConfig;
        pluginDir: string;
        manifest: ChatChannelPluginManifest;
        config: Record<string, ChatChannelPluginConfigValue>;
        secrets: Record<string, string>;
        fingerprint: string;
      }
    >();
    for (const bot of config.bots) {
      if (bot.provider !== "plugin") continue;
      if (!bot.enabled) {
        setStatus(bot, "disabled");
        continue;
      }
      if (!bot.pluginId) {
        setStatus(bot, "error", "未选择渠道插件");
        continue;
      }
      const found = await findChatChannelPlugin(bot.pluginId);
      if (!found || found.descriptor.status !== "ok" || !found.manifest) {
        setStatus(
          bot,
          "error",
          !found
            ? `渠道插件未安装：${bot.pluginId}`
            : `渠道插件不可用：${found.descriptor.error ?? found.descriptor.status}`,
        );
        continue;
      }
      let secrets: Record<string, string>;
      try {
        secrets = await loadPluginSecrets(deps.credentialService, bot);
      } catch (error) {
        setStatus(bot, "error", error instanceof Error ? error.message : String(error));
        continue;
      }
      let validated: ReturnType<typeof validateChatChannelPluginConfig>;
      try {
        validated = validateChatChannelPluginConfig(found.manifest, bot.pluginConfig, secrets);
      } catch (error) {
        setStatus(bot, "error", error instanceof Error ? error.message : String(error));
        continue;
      }
      const fingerprint = await computeFingerprint(bot, found.manifest, validated.secrets);
      desired.set(bot.id, {
        bot,
        pluginDir: found.descriptor.pluginDir,
        manifest: found.manifest,
        config: validated.config,
        secrets: validated.secrets,
        fingerprint,
      });
    }
    const stopped: RuntimeEntry[] = [];
    for (const [botId, entry] of entries) {
      const target = desired.get(botId);
      if (target && target.fingerprint === entry.fingerprint) continue;
      entry.controller.abort();
      entries.delete(botId);
      stopped.push(entry);
      if (!target) {
        const oldBot = config.bots.find((bot) => bot.id === botId);
        if (oldBot) {
          setStatus(oldBot, oldBot.enabled ? "idle" : "disabled");
        }
      }
    }
    await Promise.allSettled(stopped.map((entry) => entry.done));
    if (disposed || !isLatest()) return;
    for (const [botId, target] of desired) {
      if (entries.has(botId)) continue;
      const controller = new AbortController();
      const entry: RuntimeEntry = {
        botId,
        pluginId: target.manifest.id,
        fingerprint: target.fingerprint,
        controller,
        done: Promise.resolve(),
        process: null,
      };
      entry.done = runBot(
        target.bot,
        target.pluginDir,
        target.manifest,
        target.config,
        target.secrets,
        entry,
        controller.signal,
      )
        .catch((error: unknown) => {
          deps.logger.warn(
            undefined,
            `渠道插件运行时异常 bot=${botId}: ${error instanceof Error ? error.message : String(error)}`,
          );
        })
        .finally(() => {
          if (entries.get(botId) === entry) entries.delete(botId);
        });
      entries.set(botId, entry);
    }
  }

  function scheduleRefresh(config?: BotsConfigFile) {
    void refreshQueue
      .enqueue(async (isLatest) => {
        const current = config ?? (await deps.readConfig());
        await refreshReconcile(current, isLatest);
      })
      .catch((error: unknown) => {
        deps.logger.warn(
          undefined,
          `刷新渠道插件运行时失败：${error instanceof Error ? error.message : String(error)}`,
        );
      });
  }

  async function testDraft(params: {
    pluginId: string;
    pluginConfig?: Record<string, ChatChannelPluginConfigValue>;
    pluginSecrets?: Record<string, string>;
  }): Promise<{ ok: boolean; message: string }> {
    const found = await findChatChannelPlugin(params.pluginId);
    if (!found || found.descriptor.status !== "ok" || !found.manifest) {
      return {
        ok: false,
        message: !found
          ? `渠道插件未安装：${params.pluginId}`
          : `渠道插件不可用：${found.descriptor.error ?? found.descriptor.status}`,
      };
    }
    let validated: ReturnType<typeof validateChatChannelPluginConfig>;
    try {
      validated = validateChatChannelPluginConfig(
        found.manifest,
        params.pluginConfig,
        params.pluginSecrets,
      );
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
    const testBotId = `test-${randomUUID()}`;
    const dataPath = join(await ensureChatChannelDataDir("_tests"), testBotId);
    await mkdir(dataPath, { recursive: true });
    let process: AdapterProcess | null = null;
    try {
      process = createAdapterProcess({
        botId: testBotId,
        pluginId: found.manifest.id,
        pluginDir: found.descriptor.pluginDir,
        manifest: found.manifest,
        config: validated.config,
        secrets: validated.secrets,
        dataPath,
        locale: locale(),
        onInboundMessage: async () => undefined,
        onStatus: () => undefined,
        onLog: (level, message) => {
          if (level === "debug")
            deps.logger.debug(undefined, `[plugin:${found.manifest!.id}] ${message}`);
          else if (level === "info")
            deps.logger.info(undefined, `[plugin:${found.manifest!.id}] ${message}`);
          else deps.logger.warn(undefined, `[plugin:${found.manifest!.id}] ${message}`);
        },
      });
      await initializeAdapter(process, {
        botId: testBotId,
        pluginId: found.manifest.id,
        config: validated.config,
        secrets: validated.secrets,
        dataPath,
        locale: locale(),
      });
      const result = await process.request("test", {}, TEST_TIMEOUT_MS);
      const parsed = chatChannelTestResultSchema.safeParse(result);
      if (!parsed.success) {
        return { ok: false, message: "适配器 test 返回格式非法" };
      }
      return {
        ok: parsed.data.ok,
        message: parsed.data.message ?? (parsed.data.ok ? "连接成功" : "连接失败"),
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    } finally {
      if (process) await process.shutdown().catch(() => undefined);
      await rm(join(await ensureChatChannelDataDir("_tests"), testBotId), {
        recursive: true,
        force: true,
      }).catch(() => undefined);
    }
  }

  async function testBot(bot: BotConfig): Promise<{ ok: boolean; message: string }> {
    if (!bot.pluginId) return { ok: false, message: "未选择渠道插件" };
    let secrets: Record<string, string>;
    try {
      secrets = await loadPluginSecrets(deps.credentialService, bot);
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
    return testDraft({
      pluginId: bot.pluginId,
      pluginConfig: bot.pluginConfig,
      pluginSecrets: secrets,
    });
  }

  async function send(bot: BotConfig, message: BotOutboundMessage): Promise<void> {
    const entry = entries.get(bot.id);
    const process = entry?.process;
    if (!entry || !process || entry.controller.signal.aborted || process.exited) {
      throw new Error("渠道适配器未运行，请检查接入状态");
    }
    const conversationId = message.providerUserId;
    const userId = bot.providerUserId?.trim() || conversationId;
    const params = {
      messageId: randomUUID(),
      conversationId,
      userId,
      text: message.text,
      ...(message.replyToMessageId ? { replyToMessageId: message.replyToMessageId } : {}),
    };
    let lastError: Error | null = null;
    for (const [attempt, delayMs] of RETRY_DELAYS_MS.entries()) {
      if (delayMs > 0) await wait(delayMs);
      try {
        const raw = await process.request("outbound.send", params, OUTBOUND_SEND_TIMEOUT_MS);
        const parsed = chatChannelOutboundSendResultSchema.safeParse(raw);
        if (!parsed.success) {
          throw new Error("渠道插件 outbound.send 返回格式非法");
        }
        if (parsed.data.ok) return;
        const error = new Error(parsed.data.error.message);
        if (!parsed.data.error.retryable || attempt === RETRY_DELAYS_MS.length - 1) {
          throw error;
        }
        lastError = error;
      } catch (error) {
        if (
          error instanceof AdapterRequestError &&
          RETRYABLE_SEND_ERROR_CODES.has(error.code) &&
          attempt < RETRY_DELAYS_MS.length - 1
        ) {
          lastError = error;
          continue;
        }
        if (attempt < RETRY_DELAYS_MS.length - 1 && !(error instanceof AdapterRequestError)) {
          lastError = error instanceof Error ? error : new Error(String(error));
          continue;
        }
        throw error instanceof Error ? error : new Error(String(error));
      }
    }
    throw lastError ?? new Error("渠道消息发送失败");
  }

  return {
    async refresh(config?: BotsConfigFile) {
      await refreshQueue.enqueue(async (isLatest) => {
        const current = config ?? (await deps.readConfig());
        await refreshReconcile(current, isLatest);
      });
    },
    scheduleRefresh,
    stopBot(botId: string) {
      entries.get(botId)?.controller.abort();
    },
    send,
    testBot,
    testDraft,
    async dispose() {
      disposed = true;
      refreshQueue.invalidate();
      const pending = [...entries.values()];
      entries.clear();
      for (const entry of pending) entry.controller.abort();
      await Promise.allSettled(
        pending.map(async (entry) => {
          await entry.process?.shutdown().catch(() => undefined);
          await entry.done;
        }),
      );
    },
  };
}
