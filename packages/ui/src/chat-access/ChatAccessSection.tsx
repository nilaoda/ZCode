import { useCallback, useEffect, useRef, useState } from "react";
import { Bot, Download, FolderOpen, LoaderCircle, Plus, Settings2 } from "lucide-react";
import {
  DEFAULT_BOT_COMMANDS,
  createUuid,
  type BotConfig,
  type BotServiceStatus,
  type BotWorkspaceRef,
  type BotsConfigFile,
  type ChatChannelPluginDescriptor,
} from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { cn } from "@/components/lib/utils.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { ChannelPluginsDialog } from "./ChannelPluginsDialog.js";
import { BotDetailPanel } from "./BotDetailPanel.js";
import { ChatAccessWizard, createEmptyWizard, type WizardState } from "./ChatAccessWizard.js";
import { runtimeDotClass, runtimeStatusLabel } from "./ChatAccessControls.js";
import {
  buildChannelPluginConfig,
  collectChannelPluginSecrets,
  createChannelConfigDraft,
  formatChannelAccessError,
} from "./channelConfig.js";

const STATUS_POLL_INTERVAL_MS = 3_000;
const BIND_POLL_INTERVAL_MS = 500;

export function ChatAccessSection() {
  const { intl } = useZCodeIntl();
  const platform = usePlatform();
  const { botsService } = useServices();
  const confirmDialog = useConfirmDialog();
  const [config, setConfig] = useState<BotsConfigFile>({ version: 3, bots: [] });
  const [status, setStatus] = useState<BotServiceStatus | null>(null);
  const [workspaceRefs, setWorkspaceRefs] = useState<BotWorkspaceRef[]>([]);
  const [plugins, setPlugins] = useState<ChatChannelPluginDescriptor[]>([]);
  const [pluginsDir, setPluginsDir] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [wizard, setWizard] = useState<WizardState | null>(null);
  const [pluginsDialogOpen, setPluginsDialogOpen] = useState(false);
  const [pluginsDialogFocusSchema, setPluginsDialogFocusSchema] = useState(false);
  const [pluginsRefreshing, setPluginsRefreshing] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const wizardRef = useRef<WizardState | null>(null);
  wizardRef.current = wizard;
  const selectedBotRef = useRef<BotConfig | null>(null);

  const selectedBot = config.bots.find((bot) => bot.id === selectedBotId) ?? null;
  selectedBotRef.current = selectedBot;
  const selectedRuntime = status?.botRuntime.find((item) => item.botId === selectedBotId);

  const reloadConfig = useCallback(async () => {
    if (!botsService) return null;
    const next = await botsService.getConfig();
    setConfig(next);
    return next;
  }, [botsService]);

  const reloadStatus = useCallback(async () => {
    if (!botsService) return;
    try {
      setStatus(await botsService.getStatus());
    } catch (error) {
      logger.debug("[ChatAccess] 刷新接入状态失败", { error });
    }
  }, [botsService]);

  const reloadPlugins = useCallback(
    async (refreshRuntime = false) => {
      if (!botsService) return;
      setPluginsRefreshing(true);
      try {
        const result = refreshRuntime
          ? await botsService.refreshChannelPlugins()
          : await botsService.listChannelPlugins();
        setPlugins(result.plugins);
        setPluginsDir(result.directory);
      } catch (error) {
        logger.warn("[ChatAccess] 扫描渠道插件失败", { error });
        toast(
          intl.formatMessage(
            { id: "chatAccess.error.loadPlugins" },
            { error: formatChannelAccessError(error) },
          ),
        );
      } finally {
        setPluginsRefreshing(false);
      }
    },
    [botsService, intl],
  );

  useEffect(() => {
    if (!botsService) {
      setLoading(false);
      setLoadError(intl.formatMessage({ id: "chatAccess.unavailable" }));
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void Promise.all([
      botsService.getConfig(),
      botsService.getStatus(),
      botsService.listChannelPlugins(),
      botsService.listWorkspaceRefs(),
    ])
      .then(([nextConfig, nextStatus, pluginResult, refs]) => {
        if (cancelled) return;
        setConfig(nextConfig);
        setStatus(nextStatus);
        setPlugins(pluginResult.plugins);
        setPluginsDir(pluginResult.directory);
        setWorkspaceRefs(refs);
        if (nextConfig.bots[0]) {
          setSelectedBotId((current) => current ?? nextConfig.bots[0]!.id);
        }
      })
      .catch((error) => {
        logger.error("[ChatAccess] 加载聊天接入失败", {
          error: formatChannelAccessError(error),
        });
        if (!cancelled) setLoadError(formatChannelAccessError(error));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [botsService, intl]);

  useEffect(() => {
    if (!botsService) return undefined;
    const timer = window.setInterval(() => {
      void reloadStatus();
    }, STATUS_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [botsService, reloadStatus]);

  useEffect(() => {
    if (!wizard) return undefined;
    const timer = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [wizard]);

  useEffect(() => {
    if (!botsService || !wizard || wizard.step !== 3 || !wizard.botId) return undefined;
    let cancelled = false;
    const timer = window.setInterval(() => {
      if (wizard.bindCode && Date.now() >= wizard.bindCode.expiresAt) return;
      void reloadConfig()
        .then((next) => {
          if (cancelled || !next) return;
          const bot = next.bots.find((item) => item.id === wizard.botId);
          if (bot?.providerUserId) {
            setWizard((current) =>
              current && current.botId === wizard.botId
                ? {
                    ...current,
                    step: 4,
                    nameDraft: bot.name,
                    allowedWorkspaces: bot.allowedWorkspaces,
                    replyMode: bot.replyMode,
                    bindCode: undefined,
                  }
                : current,
            );
          }
        })
        .catch(() => undefined);
    }, BIND_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [botsService, reloadConfig, wizard]);

  const openPluginsDialog = useCallback(
    (focusSchema: boolean) => {
      setPluginsDialogFocusSchema(focusSchema);
      setPluginsDialogOpen(true);
      void reloadPlugins(false);
    },
    [reloadPlugins],
  );

  const handleOpenDirectory = useCallback(async () => {
    if (!pluginsDir) return;
    const result = await platform.openInFileManager(pluginsDir);
    if (!result.success) {
      toast(
        intl.formatMessage({ id: "chatAccess.openDirectoryFailed" }, { error: result.error ?? "" }),
      );
    }
  }, [intl, platform, pluginsDir]);

  const replaceBotInConfig = useCallback((saved: BotConfig) => {
    setConfig((previous) => ({
      ...previous,
      bots: previous.bots.some((bot) => bot.id === saved.id)
        ? previous.bots.map((bot) => (bot.id === saved.id ? saved : bot))
        : [...previous.bots, saved],
    }));
  }, []);

  const handleChoosePlugin = useCallback((manifest: ChatChannelPluginDescriptor) => {
    setWizard((current) => ({
      ...(current ?? createEmptyWizard()),
      step: 2,
      pluginId: manifest.id,
      configDraft: createChannelConfigDraft(manifest.config),
      secrets: {},
      testResult: null,
      error: null,
      nameDraft: current?.nameDraft || manifest.name,
    }));
  }, []);

  const handleWizardTestAndContinue = useCallback(async () => {
    if (!botsService || !wizard?.pluginId) return;
    const manifest = plugins.find((plugin) => plugin.id === wizard.pluginId);
    if (!manifest || manifest.status !== "ok") {
      setWizard((current) =>
        current
          ? { ...current, error: intl.formatMessage({ id: "chatAccess.wizard.pluginUnavailable" }) }
          : current,
      );
      return;
    }
    const pluginConfig = buildChannelPluginConfig(manifest.config, wizard.configDraft);
    const pluginSecrets = collectChannelPluginSecrets(manifest.config, wizard.secrets);
    setWizard((current) =>
      current ? { ...current, testing: true, testResult: null, error: null } : current,
    );
    try {
      const testResult = await botsService.testChannelPlugin({
        pluginId: manifest.id,
        pluginConfig,
        pluginSecrets,
      });
      if (!testResult.ok) {
        setWizard((current) =>
          current
            ? {
                ...current,
                testing: false,
                testResult: { ok: false, message: testResult.message },
              }
            : current,
        );
        return;
      }
      const botId = wizard.botId ?? `bot-${createUuid()}`;
      const draftBot: BotConfig = {
        id: botId,
        name: wizard.nameDraft.trim() || manifest.name,
        provider: "plugin",
        enabled: true,
        pluginId: manifest.id,
        pluginConfig,
        allowedWorkspaces: wizard.allowedWorkspaces,
        allowedCommands: { ...DEFAULT_BOT_COMMANDS },
        currentOptions: {},
        replyMode: wizard.replyMode,
      };
      const saved = await botsService.saveBot({ bot: draftBot, pluginSecrets });
      replaceBotInConfig(saved);
      let bindCode: { code: string; expiresAt: number };
      try {
        bindCode = await botsService.createBindCode({ botId: saved.id });
      } catch (bindError) {
        setWizard((current) =>
          current
            ? {
                ...current,
                botId: saved.id,
                testing: false,
                error: formatChannelAccessError(bindError),
              }
            : current,
        );
        return;
      }
      setWizard((current) =>
        current
          ? {
              ...current,
              step: 3,
              botId: saved.id,
              testing: false,
              testResult: { ok: true, message: testResult.message },
              bindCode,
              error: null,
            }
          : current,
      );
      void reloadStatus();
    } catch (error) {
      setWizard((current) =>
        current
          ? {
              ...current,
              testing: false,
              error: formatChannelAccessError(error),
            }
          : current,
      );
    }
  }, [botsService, intl, plugins, reloadStatus, replaceBotInConfig, wizard]);

  const handleRegenerateBindCode = useCallback(async () => {
    if (!botsService || !wizard?.botId) return;
    try {
      const bindCode = await botsService.createBindCode({ botId: wizard.botId });
      setWizard((current) => (current ? { ...current, bindCode, error: null } : current));
    } catch (error) {
      setWizard((current) =>
        current ? { ...current, error: formatChannelAccessError(error) } : current,
      );
    }
  }, [botsService, wizard]);

  const handleCancelWizard = useCallback(async () => {
    const currentWizard = wizardRef.current;
    if (!currentWizard) return;
    if (currentWizard.botId && botsService) {
      try {
        await botsService.deleteBot(currentWizard.botId);
        setConfig((previous) => ({
          ...previous,
          bots: previous.bots.filter((bot) => bot.id !== currentWizard.botId),
        }));
        void reloadStatus();
      } catch (error) {
        logger.warn("[ChatAccess] 删除未完成的接入失败", { error });
      }
    }
    setWizard(null);
  }, [botsService, reloadStatus]);

  const handleCopyBindCommand = useCallback(async () => {
    if (!wizard?.bindCode) return;
    try {
      await navigator.clipboard.writeText(`/bind ${wizard.bindCode.code}`);
      toast(intl.formatMessage({ id: "chatAccess.binding.copied" }));
    } catch {
      toast(intl.formatMessage({ id: "chatAccess.binding.copyFailed" }));
    }
  }, [intl, wizard]);

  const handleFinishWizard = useCallback(async () => {
    if (!botsService || !wizard?.botId) return;
    const existing = config.bots.find((bot) => bot.id === wizard.botId);
    if (!existing) {
      setWizard((current) =>
        current
          ? { ...current, error: intl.formatMessage({ id: "chatAccess.wizard.botMissing" }) }
          : current,
      );
      return;
    }
    setWizard((current) => (current ? { ...current, saving: true, error: null } : current));
    try {
      const saved = await botsService.saveBot({
        bot: {
          ...existing,
          name: wizard.nameDraft.trim() || existing.name,
          allowedWorkspaces: wizard.allowedWorkspaces,
          replyMode: wizard.replyMode,
        },
      });
      replaceBotInConfig(saved);
      setSelectedBotId(saved.id);
      setWizard(null);
      void reloadStatus();
      toast(intl.formatMessage({ id: "chatAccess.saved" }));
    } catch (error) {
      setWizard((current) =>
        current ? { ...current, saving: false, error: formatChannelAccessError(error) } : current,
      );
    }
  }, [botsService, config.bots, intl, reloadStatus, replaceBotInConfig, wizard]);

  const handleDeleteBot = useCallback(
    async (bot: BotConfig) => {
      if (!botsService) return;
      const confirmed = await confirmDialog({
        title: intl.formatMessage({ id: "chatAccess.delete.title" }),
        description: intl.formatMessage(
          { id: "chatAccess.delete.description" },
          { name: bot.name || bot.id },
        ),
        confirmLabel: intl.formatMessage({ id: "chatAccess.delete.confirm" }),
        confirmVariant: "destructive",
      });
      if (!confirmed) return;
      try {
        await botsService.deleteBot(bot.id);
        setConfig((previous) => ({
          ...previous,
          bots: previous.bots.filter((item) => item.id !== bot.id),
        }));
        if (selectedBotId === bot.id) {
          setSelectedBotId(null);
        }
        void reloadStatus();
        toast(intl.formatMessage({ id: "chatAccess.deleted" }));
      } catch (error) {
        toast(
          intl.formatMessage(
            { id: "chatAccess.error.save" },
            { error: formatChannelAccessError(error) },
          ),
        );
      }
    },
    [botsService, confirmDialog, intl, reloadStatus, selectedBotId],
  );

  if (loading) {
    return (
      <div className="flex h-48 items-center justify-center gap-2 text-ui-base text-foreground-subtle">
        <LoaderCircle className="size-4 animate-spin" />
        {intl.formatMessage({ id: "common.loading" })}
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="rounded-lg border border-destructive/30 bg-destructive-surface px-4 py-3 text-ui-base text-destructive-surface-foreground">
        {loadError}
      </div>
    );
  }

  const bindRemainingMs = wizard?.bindCode ? Math.max(0, wizard.bindCode.expiresAt - nowMs) : 0;
  const bindExpired = Boolean(wizard?.bindCode && bindRemainingMs <= 0);
  const wizardPlugin = wizard?.pluginId
    ? (plugins.find((plugin) => plugin.id === wizard.pluginId) ?? null)
    : null;
  const wizardSavedBot = wizard?.botId
    ? (config.bots.find((bot) => bot.id === wizard.botId) ?? null)
    : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="text-ui-settings-title font-medium text-foreground lg:text-ui-settings-title-lg">
            {intl.formatMessage({ id: "settings.chatAccess.title" })}
          </h2>
          <p className="max-w-2xl text-ui-base leading-6 text-foreground-subtle">
            {intl.formatMessage({ id: "chatAccess.description" })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" onClick={() => openPluginsDialog(false)}>
            <Settings2 className="size-4" />
            {intl.formatMessage({ id: "chatAccess.actions.plugins" })}
          </Button>
          <Button type="button" variant="outline" onClick={() => openPluginsDialog(true)}>
            <Download className="size-4" />
            {intl.formatMessage({ id: "chatAccess.actions.downloadSchema" })}
          </Button>
        </div>
      </div>

      {wizard === null && config.bots.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-4 rounded-xl border border-border bg-background px-6 py-12 text-center">
          <Bot className="size-8 text-foreground-subtle" />
          <div className="space-y-1">
            <div className="text-ui-lg font-medium text-foreground">
              {intl.formatMessage({ id: "chatAccess.empty.title" })}
            </div>
            <p className="max-w-lg text-ui-base leading-6 text-foreground-subtle">
              {intl.formatMessage({ id: "chatAccess.empty.description" })}
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <Button
              type="button"
              size="lg"
              onClick={() => {
                setWizard({ ...createEmptyWizard(), step: 1 });
                setSelectedBotId(null);
              }}
            >
              <Plus className="size-4" />
              {intl.formatMessage({ id: "chatAccess.actions.add" })}
            </Button>
            {plugins.length === 0 ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={() => void handleOpenDirectory()}
                >
                  <FolderOpen className="size-4" />
                  {intl.formatMessage({ id: "chatAccess.actions.openDirectory" })}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={() => openPluginsDialog(true)}
                >
                  <Download className="size-4" />
                  {intl.formatMessage({ id: "chatAccess.actions.downloadSchema" })}
                </Button>
              </>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-[220px_minmax(0,1fr)]">
          <aside className="min-w-0 space-y-1">
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="w-full justify-start gap-2"
              disabled={Boolean(wizard)}
              onClick={() => {
                setWizard(createEmptyWizard());
                setSelectedBotId(null);
              }}
            >
              <Plus className="size-4" />
              {intl.formatMessage({ id: "chatAccess.actions.add" })}
            </Button>
            <div className="min-h-0 space-y-1 overflow-y-auto">
              {config.bots.map((bot) => {
                const runtime = status?.botRuntime.find((item) => item.botId === bot.id);
                const active = wizard === null && selectedBotId === bot.id;
                const pluginName = bot.pluginId
                  ? (plugins.find((plugin) => plugin.id === bot.pluginId)?.name ?? bot.pluginId)
                  : "-";
                return (
                  <button
                    key={bot.id}
                    type="button"
                    disabled={Boolean(wizard)}
                    onClick={() => {
                      setWizard(null);
                      setSelectedBotId(bot.id);
                    }}
                    className={cn(
                      "w-full rounded-lg px-2.5 py-2.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                      active
                        ? "bg-surface-hover text-foreground"
                        : "text-foreground-subtle hover:bg-surface-hover hover:text-foreground",
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <Bot className="size-4 shrink-0" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-ui-base font-medium text-foreground">
                          {bot.name || pluginName}
                        </span>
                        <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-ui-xs text-foreground-subtle">
                          <span
                            className={cn(
                              "size-2 shrink-0 rounded-full",
                              runtimeDotClass(runtime, bot.enabled),
                            )}
                          />
                          <span className="truncate">
                            {pluginName} · {runtimeStatusLabel(intl, runtime, bot.enabled)}
                          </span>
                        </span>
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          <section className="min-w-0 rounded-xl border border-border bg-background p-4">
            {wizard ? (
              <ChatAccessWizard
                wizard={wizard}
                plugins={plugins}
                pluginsDir={pluginsDir}
                pluginsRefreshing={pluginsRefreshing}
                workspaceRefs={workspaceRefs}
                wizardPlugin={wizardPlugin}
                wizardSavedBot={wizardSavedBot}
                bindExpired={bindExpired}
                bindRemainingMs={bindRemainingMs}
                onCancel={() => void handleCancelWizard()}
                onOpenDirectory={() => void handleOpenDirectory()}
                onOpenSchema={() => openPluginsDialog(true)}
                onRescan={() => void reloadPlugins(false)}
                onChoosePlugin={handleChoosePlugin}
                onUpdateWizard={(updater) =>
                  setWizard((current) => (current ? updater(current) : current))
                }
                onTestAndContinue={() => void handleWizardTestAndContinue()}
                onRegenerateBindCode={() => void handleRegenerateBindCode()}
                onCopyBindCommand={() => void handleCopyBindCommand()}
                onFinish={() => void handleFinishWizard()}
              />
            ) : selectedBot ? (
              <BotDetailPanel
                key={`${selectedBot.id}:${selectedBot.pluginId ?? ""}`}
                bot={selectedBot}
                runtime={selectedRuntime}
                plugins={plugins}
                pluginsDir={pluginsDir}
                workspaceRefs={workspaceRefs}
                onRefreshConfig={reloadConfig}
                onReplaceBot={replaceBotInConfig}
                onDelete={() => void handleDeleteBot(selectedBot)}
                onOpenPlugins={() => openPluginsDialog(false)}
                onRefreshPlugins={() => reloadPlugins(true)}
                onStatusRefresh={reloadStatus}
              />
            ) : (
              <div className="flex h-64 flex-col items-center justify-center gap-3 text-ui-base text-foreground-subtle">
                <Bot className="size-8" />
                <div>{intl.formatMessage({ id: "chatAccess.empty.selectBot" })}</div>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={() => setWizard(createEmptyWizard())}
                >
                  <Plus className="size-4" />
                  {intl.formatMessage({ id: "chatAccess.actions.add" })}
                </Button>
              </div>
            )}
          </section>
        </div>
      )}

      <ChannelPluginsDialog
        open={pluginsDialogOpen}
        onOpenChange={setPluginsDialogOpen}
        plugins={plugins}
        directory={pluginsDir}
        refreshing={pluginsRefreshing}
        focusSchema={pluginsDialogFocusSchema}
        onRefresh={() => reloadPlugins(true)}
      />
    </div>
  );
}
