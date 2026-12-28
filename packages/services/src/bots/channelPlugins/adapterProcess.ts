import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import {
  chatChannelErrorDataSchema,
  chatChannelInboundMessageParamsSchema,
  chatChannelLogNotificationSchema,
  chatChannelStatusNotificationSchema,
  type ChatChannelErrorData,
  type ChatChannelInboundMessageParams,
  type ChatChannelPluginConfigValue,
  type ChatChannelPluginManifest,
  type ChatChannelStatusNotification,
} from "@zcode/shared";

const SHUTDOWN_TIMEOUT_MS = 2_000;

interface JsonRpcMessage {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: unknown;
  result?: unknown;
  error?: { code?: unknown; message?: unknown; data?: unknown };
}

export interface AdapterProcess {
  request(method: string, params: unknown, timeoutMs: number): Promise<unknown>;
  notify(method: string, params: unknown): void;
  kill(): void;
  shutdown(): Promise<void>;
  readonly closed: Promise<void>;
  readonly exited: boolean;
  readonly pid: number | undefined;
}

export interface ChannelAdapterProcessOptions {
  botId: string;
  pluginId: string;
  pluginDir: string;
  manifest: ChatChannelPluginManifest;
  config: Record<string, ChatChannelPluginConfigValue>;
  secrets: Record<string, string>;
  dataPath: string;
  locale: string;
  onInboundMessage(params: ChatChannelInboundMessageParams): Promise<void>;
  onStatus(params: ChatChannelStatusNotification): void;
  onLog(level: "debug" | "info" | "warn" | "error", message: string, data?: unknown): void;
}

export class AdapterRequestError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "AdapterRequestError";
  }
}

/** 宿主对适配器请求返回的结构化业务错误；message 可翻译，data 保持机器可读。 */
export class ChatChannelHostError extends Error {
  readonly data: ChatChannelErrorData;

  constructor(message: string, data: ChatChannelErrorData) {
    super(message);
    this.name = "ChatChannelHostError";
    this.data = chatChannelErrorDataSchema.parse(data);
  }
}

export function createHostRuntimeGoneError(detail: Record<string, unknown>): ChatChannelHostError {
  return new ChatChannelHostError("渠道适配器未运行，请检查接入状态", {
    kind: "host_runtime_gone",
    retryable: false,
    selfHeal: "restart_process",
    detail,
  });
}

function errorDataForInboundFailure(error: unknown): ChatChannelErrorData {
  if (error instanceof ChatChannelHostError) {
    return error.data;
  }
  // 未分类异常不可假定可重试；插件按非重试错误推进游标，避免永久堵住队列。
  return {
    kind: "provider_failed",
    retryable: false,
    selfHeal: null,
  };
}

export function createAdapterProcess(options: ChannelAdapterProcessOptions): AdapterProcess {
  const [program, ...args] = options.manifest.command;
  if (!program) {
    throw new Error("渠道插件 manifest 缺少 command");
  }
  const child: ChildProcessWithoutNullStreams = spawn(program, args, {
    cwd: options.pluginDir,
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
    shell: false,
    windowsHide: true,
  });
  let exited = false;
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;
  let spawnError: Error | null = null;
  let nextId = 1;
  const pending = new Map<
    string,
    {
      resolve(value: unknown): void;
      reject(error: Error): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  const rejectPending = (reason: Error) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(reason);
    }
    pending.clear();
  };

  const writeMessage = (message: unknown): Promise<void> => {
    if (exited || child.stdin.destroyed || !child.stdin.writable) {
      return Promise.reject(new Error("渠道插件进程已退出"));
    }
    return new Promise((resolve, reject) => {
      try {
        child.stdin.write(`${JSON.stringify(message)}\n`, (error) => {
          if (error) reject(error);
          else resolve();
        });
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  };

  const request = async (method: string, params: unknown, timeoutMs: number): Promise<unknown> => {
    const id = nextId++;
    const response = new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(String(id));
        reject(new Error(`渠道插件请求超时：${method} (${timeoutMs}ms)`));
      }, timeoutMs);
      timer.unref();
      pending.set(String(id), { resolve, reject, timer });
    });
    try {
      await writeMessage({ jsonrpc: "2.0", id, method, params });
    } catch (error) {
      const entry = pending.get(String(id));
      if (entry) {
        clearTimeout(entry.timer);
        pending.delete(String(id));
      }
      throw error;
    }
    return response;
  };

  const notify = (method: string, params: unknown) => {
    void writeMessage({ jsonrpc: "2.0", method, params }).catch((error: unknown) => {
      options.onLog(
        "warn",
        `渠道插件通知发送失败：${method}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  };

  const sendResult = (id: string | number, result: unknown) => {
    void writeMessage({ jsonrpc: "2.0", id, result }).catch(() => undefined);
  };
  const sendError = (id: string | number | null, code: number, message: string, data?: unknown) => {
    void writeMessage({
      jsonrpc: "2.0",
      id,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    }).catch(() => undefined);
  };

  const handleIncomingRequest = async (message: JsonRpcMessage) => {
    const id = message.id;
    const method = typeof message.method === "string" ? message.method : "";
    try {
      if (method === "inbound.message") {
        const parsed = chatChannelInboundMessageParamsSchema.safeParse(message.params);
        if (!parsed.success) {
          if (typeof id === "string" || typeof id === "number") {
            sendError(id, -32602, `inbound.message 参数非法: ${parsed.error.message}`, {
              kind: "plugin_protocol",
              retryable: false,
              selfHeal: null,
            });
          }
          return;
        }
        try {
          await options.onInboundMessage(parsed.data);
          if (typeof id === "string" || typeof id === "number") {
            sendResult(id, { ok: true });
          }
        } catch (error) {
          if (typeof id === "string" || typeof id === "number") {
            sendError(
              id,
              -32000,
              error instanceof Error ? error.message : String(error),
              errorDataForInboundFailure(error),
            );
          }
        }
        return;
      }
      if (typeof id === "string" || typeof id === "number") {
        sendError(id, -32601, `未知方法：${method}`, {
          kind: "plugin_protocol",
          retryable: false,
          selfHeal: null,
        });
      }
    } catch (error) {
      if (typeof id === "string" || typeof id === "number") {
        sendError(id, -32000, error instanceof Error ? error.message : String(error), {
          kind: "provider_failed",
          retryable: false,
          selfHeal: null,
        });
      }
    }
  };

  const handleIncomingNotification = (message: JsonRpcMessage) => {
    const method = typeof message.method === "string" ? message.method : "";
    if (method === "status") {
      const parsed = chatChannelStatusNotificationSchema.safeParse(message.params);
      if (!parsed.success) {
        options.onLog("warn", `渠道插件上报了非法 status: ${parsed.error.message}`);
        return;
      }
      options.onStatus(parsed.data);
      return;
    }
    if (method === "log") {
      const parsed = chatChannelLogNotificationSchema.safeParse(message.params);
      if (!parsed.success) {
        options.onLog("warn", `渠道插件上报了非法 log: ${parsed.error.message}`);
        return;
      }
      const data = parsed.data.data === undefined ? undefined : JSON.stringify(parsed.data.data);
      options.onLog(parsed.data.level, parsed.data.message, data);
    }
  };

  const handleLine = (line: string) => {
    if (!line.trim()) return;
    if (Buffer.byteLength(line, "utf8") > 4 * 1024 * 1024) {
      options.onLog("warn", "渠道插件输出单帧超过 4 MiB 上限，已忽略");
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      options.onLog("warn", "渠道插件 stdout 输出非 JSON 行，已忽略");
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      options.onLog("warn", "渠道插件输出不是 JSON 对象");
      return;
    }
    const message = parsed as JsonRpcMessage;
    const hasId = typeof message.id === "string" || typeof message.id === "number";
    const hasResponse = "result" in message || "error" in message;
    if (hasId && hasResponse && typeof message.method !== "string") {
      const entry = pending.get(String(message.id));
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(String(message.id));
      if (message.error) {
        const code = typeof message.error.code === "number" ? message.error.code : -32000;
        const text = typeof message.error.message === "string" ? message.error.message : "未知错误";
        entry.reject(new AdapterRequestError(text, code, message.error.data));
      } else {
        entry.resolve(message.result);
      }
      return;
    }
    if (typeof message.method === "string") {
      if (hasId) {
        void handleIncomingRequest(message);
      } else {
        handleIncomingNotification(message);
      }
    }
  };

  const stdoutReader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  stdoutReader.on("line", handleLine);
  const stderrReader = createInterface({ input: child.stderr, crlfDelay: Infinity });
  stderrReader.on("line", (line) => {
    if (line.trim()) options.onLog("debug", `stderr: ${line.slice(0, 2000)}`);
  });
  child.stdin.on("error", () => undefined);
  child.on("error", (error) => {
    spawnError = error;
    if (child.pid === undefined && !exited) {
      exited = true;
      stdoutReader.close();
      stderrReader.close();
      rejectPending(new Error(`无法启动渠道插件进程：${error.message}`));
      resolveClosed();
    }
  });
  child.on("close", (code, signal) => {
    exited = true;
    exitCode = code;
    exitSignal = signal;
    stdoutReader.close();
    stderrReader.close();
    const detail = spawnError
      ? spawnError.message
      : `退出码 ${exitCode ?? "null"}${exitSignal ? `，信号 ${exitSignal}` : ""}`;
    rejectPending(new Error(`渠道插件进程已退出（${detail}）`));
    resolveClosed();
  });

  return {
    request,
    notify,
    kill() {
      if (!exited) {
        try {
          child.kill();
        } catch {
          // 进程可能已退出。
        }
      }
    },
    async shutdown() {
      if (exited) return;
      try {
        await request("shutdown", {}, SHUTDOWN_TIMEOUT_MS);
      } catch {
        // shutdown 超时或失败后直接终止。
      }
      if (!exited) {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }
      await Promise.race([closed, wait(500)]);
      if (!exited) {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    },
    closed,
    get exited() {
      return exited;
    },
    get pid() {
      return child.pid;
    },
  };
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
