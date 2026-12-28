import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Copy, FolderOpen, LoaderCircle, RefreshCw, Settings2, Trash2 } from "lucide-react";
import type {
  BotConfig,
  BotRuntimeInfo,
  BotsConfigFile,
  BotWorkspaceRef,
  ChatChannelPluginConfigField,
  ChatChannelPluginConfigValue,
  ChatChannelPluginDescriptor,
} from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Switch } from "@/components/ui/switch.js";
import { toast } from "@/components/ui/toast.js";
import { cn } from "@/components/lib/utils.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";
import { ChannelConfigForm } from "./ChannelConfigForm.js";
import {
  ReplyModeRow,
  WorkspaceAccessControl,
  runtimeDotClass,
  runtimeStatusLabel,
} from "./ChatAccessControls.js";
import {
  buildChannelPluginConfig,
  collectChannelPluginSecrets,
  createChannelConfigDraft,
  formatChannelAccessError,
} from "./channelConfig.js";

const BIND_POLL_INTERVAL_MS = 500;
const EMPTY_PLUGIN_FIELDS: readonly ChatChannelPluginConfigField[] = [];

export function BotDetailPanel({
  bot,
  runtime,
  plugins,
  pluginsDir,
  workspaceRefs,
  onRefreshConfig,
  onReplaceBot,
  onDelete,
  onOpenPlugins,
  onRefreshPlugins,
  onStatusRefresh,
}: {
  bot: BotConfig;
  runtime: BotRuntimeInfo | undefined;
  plugins: readonly ChatChannelPluginDescriptor[];
  pluginsDir: string;
  workspaceRefs: readonly BotWorkspaceRef[];
  onRefreshConfig: () => Promise<BotsConfigFile | null>;
  onReplaceBot: (bot: BotConfig) => void;
  onDelete: () => void;
  onOpenPlugins: () => void;
  onRefreshPlugins: () => Promise<void>;
  onStatusRefresh: () => Promise<void>;
}): ReactNode {
  const { intl } = useZCodeIntl();
  const platform = usePlatform();
  const { botsService } = useServices();
  const plugin = useMemo(
    () => (bot.pluginId ? (plugins.find((item) => item.id === bot.pluginId) ?? null) : null),
    [bot.pluginId, plugins],
  );
  const pluginReady = Boolean(plugin && plugin.status === "ok");
  const pluginFields = useMemo(() => plugin?.config ?? EMPTY_PLUGIN_FIELDS, [plugin]);
  const pluginFieldsSignature = useMemo(() => JSON.stringify(pluginFields), [pluginFields]);
  const [configDraft, setConfigDraft] = useState(() =>
    createChannelConfigDraft(pluginFields, bot.pluginConfig),
  );
  const [secretDraft, setSecretDraft] = useState<Record<string, string>>({});
  const [nameDraft, setNameDraft] = useState(bot.name);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [retryingDelivery, setRetryingDelivery] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bindCode, setBindCode] = useState<{ code: string; expiresAt: number } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const initializedPluginFieldsSignatureRef = useRef(pluginFieldsSignature);

  useEffect(() => {
    // 只在渠道插件表单字段实际变化时重新初始化草稿；
    // 绑定/状态轮询会返回新的 bot 对象，不能覆盖用户正在编辑的草稿。
    if (initializedPluginFieldsSignatureRef.current === pluginFieldsSignature) return;
    initializedPluginFieldsSignatureRef.current = pluginFieldsSignature;
    setConfigDraft(createChannelConfigDraft(pluginFields, bot.pluginConfig));
  }, [bot.pluginConfig, pluginFields, pluginFieldsSignature]);

  useEffect(() => {
    if (!bindCode) return undefined;
    const timer = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [bindCode]);

  useEffect(() => {
    if (!bindCode || !botsService) return undefined;
    let cancelled = false;
    const timer = window.setInterval(() => {
      if (Date.now() >= bindCode.expiresAt) return;
      void onRefreshConfig()
        .then((next) => {
          if (cancelled || !next) return;
          const updated = next.bots.find((item) => item.id === bot.id);
          if (updated?.providerUserId) setBindCode(null);
        })
        .catch(() => undefined);
    }, BIND_POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [bindCode, bot.id, botsService, onRefreshConfig]);

  const saveBotPatch = useCallback(
    async (
      patch: Partial<BotConfig>,
      pluginSecrets?: Record<string, string>,
      successMessage?: string,
    ) => {
      if (!botsService) return;
      setSaving(true);
      setError(null);
      try {
        const saved = await botsService.saveBot({
          bot: { ...bot, ...patch },
          ...(pluginSecrets ? { pluginSecrets } : {}),
        });
        onReplaceBot(saved);
        setSecretDraft({});
        if (patch.name !== undefined) setNameDraft(saved.name);
        if (successMessage) toast(successMessage);
        void onStatusRefresh();
        return saved;
      } catch (cause) {
        const message = formatChannelAccessError(cause);
        setError(message);
        toast(intl.formatMessage({ id: "chatAccess.error.save" }, { error: message }));
      } finally {
        setSaving(false);
      }
      return undefined;
    },
    [bot, botsService, intl, onReplaceBot, onStatusRefresh],
  );

  const handleSaveConfig = useCallback(async () => {
    if (!pluginReady) return;
    const pluginConfig: Record<string, ChatChannelPluginConfigValue> = buildChannelPluginConfig(
      pluginFields,
      configDraft,
    );
    const pluginSecrets = collectChannelPluginSecrets(pluginFields, secretDraft);
    await saveBotPatch(
      { pluginConfig },
      Object.keys(pluginSecrets).length > 0 ? pluginSecrets : undefined,
      intl.formatMessage({ id: "chatAccess.saved" }),
    );
  }, [configDraft, intl, pluginFields, pluginReady, saveBotPatch, secretDraft]);

  const handleTest = useCallback(async () => {
    if (!botsService) return;
    setTesting(true);
    setTestResult(null);
    setError(null);
    try {
      const result = await botsService.testBot(bot.id);
      setTestResult({ ok: result.ok, message: result.message });
    } catch (cause) {
      setTestResult({ ok: false, message: formatChannelAccessError(cause) });
    } finally {
      setTesting(false);
    }
  }, [bot.id, botsService]);

  const handleRetryDelivery = useCallback(async () => {
    const deliveryId = runtime?.deliveryRetryId;
    if (!botsService?.retryPrivateDelivery || !deliveryId) return;
    setRetryingDelivery(true);
    setError(null);
    try {
      await botsService.retryPrivateDelivery({ botId: bot.id, deliveryId });
      toast(intl.formatMessage({ id: "chatAccess.delivery.retried" }));
    } catch (cause) {
      const message = formatChannelAccessError(cause);
      setError(message);
      toast(intl.formatMessage({ id: "chatAccess.delivery.retryFailed" }, { error: message }));
    } finally {
      setRetryingDelivery(false);
      void onStatusRefresh();
    }
  }, [bot.id, botsService, intl, onStatusRefresh, runtime?.deliveryRetryId]);

  const handleCreateBindCode = useCallback(async () => {
    if (!botsService) return;
    setError(null);
    try {
      const created = await botsService.createBindCode({ botId: bot.id });
      setBindCode(created);
      setNowMs(Date.now());
    } catch (cause) {
      setError(formatChannelAccessError(cause));
    }
  }, [bot.id, botsService]);

  const handleUnbind = useCallback(async () => {
    await saveBotPatch(
      { providerUserId: undefined, displayName: undefined },
      undefined,
      intl.formatMessage({ id: "chatAccess.binding.unbound" }),
    );
  }, [intl, saveBotPatch]);

  const copyBindCommand = useCallback(async () => {
    if (!bindCode) return;
    try {
      await navigator.clipboard.writeText(`/bind ${bindCode.code}`);
      toast(intl.formatMessage({ id: "chatAccess.binding.copied" }));
    } catch {
      toast(intl.formatMessage({ id: "chatAccess.binding.copyFailed" }));
    }
  }, [bindCode, intl]);

  const bindExpired = Boolean(bindCode && bindCode.expiresAt <= nowMs);
  const bindRemainingMs = bindCode ? Math.max(0, bindCode.expiresAt - nowMs) : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <div className="truncate text-ui-lg font-medium text-foreground">
              {bot.name || plugin?.name || bot.id}
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-ui-xs text-foreground-subtle">
              <span className={cn("size-2 rounded-full", runtimeDotClass(runtime, bot.enabled))} />
              {runtimeStatusLabel(intl, runtime, bot.enabled)}
            </span>
            <Switch
              aria-label={intl.formatMessage({ id: "chatAccess.detail.enabled" })}
              checked={bot.enabled}
              disabled={saving}
              onCheckedChange={(enabled) => void saveBotPatch({ enabled })}
            />
          </div>
          <div className="mt-1 text-ui-sm text-foreground-subtle">
            {plugin ? `${plugin.name} · v${plugin.version ?? "-"}` : (bot.pluginId ?? "-")}
            {plugin
              ? ` · ${intl.formatMessage({ id: "chatAccess.detail.protocolVersion" }, { version: String(plugin.apiVersion ?? 1) })}`
              : ""}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onOpenPlugins}>
            <Settings2 className="size-3.5" />
            {intl.formatMessage({ id: "chatAccess.actions.plugins" })}
          </Button>
        </div>
      </div>

      {runtime?.deliveryError ||
      (runtime?.status === "error" && runtime.message) ||
      runtime?.deliveryRetryId ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md bg-destructive-surface px-3 py-2 text-ui-base text-destructive-surface-foreground">
          <span className="min-w-0 flex-1">
            {runtime?.deliveryError ??
              (runtime?.status === "error" && runtime.message
                ? runtime.message
                : intl.formatMessage({ id: "chatAccess.delivery.pendingRetry" }))}
          </span>
          {runtime?.deliveryRetryId ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={retryingDelivery}
              onClick={() => void handleRetryDelivery()}
            >
              {retryingDelivery ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
              {intl.formatMessage({ id: "chatAccess.delivery.retry" })}
            </Button>
          ) : null}
        </div>
      ) : null}

      {!pluginReady ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md bg-warning-surface px-3 py-2 text-ui-base text-warning-surface-foreground">
          <span className="min-w-0 flex-1">
            {!plugin
              ? intl.formatMessage(
                  { id: "chatAccess.detail.pluginMissing" },
                  { pluginId: bot.pluginId ?? "-" },
                )
              : intl.formatMessage(
                  { id: "chatAccess.detail.pluginUnavailable" },
                  { error: plugin.error ?? plugin.status },
                )}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => void onRefreshPlugins()}>
            <RefreshCw className="size-3.5" />
            {intl.formatMessage({ id: "chatAccess.plugins.rescan" })}
          </Button>
          {pluginsDir ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void platform.openInFileManager(pluginsDir)}
            >
              <FolderOpen className="size-3.5" />
              {intl.formatMessage({ id: "chatAccess.actions.openDirectory" })}
            </Button>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <div className="rounded-md bg-destructive-surface px-3 py-2 text-ui-base text-destructive-surface-foreground">
          {error}
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-2">
        <div className="text-ui-base font-medium text-foreground">
          {intl.formatMessage({ id: "chatAccess.detail.connectionTitle" })}
        </div>
      </div>
      <ChannelConfigForm
        fields={pluginFields}
        configDraft={configDraft}
        secretDraft={secretDraft}
        savedSecretKeys={bot.pluginSecretKeys}
        disabled={!pluginReady || saving}
        onConfigChange={(key, value) => setConfigDraft((current) => ({ ...current, [key]: value }))}
        onSecretChange={(key, value) => setSecretDraft((current) => ({ ...current, [key]: value }))}
      />
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          size="lg"
          disabled={!pluginReady || testing || saving}
          onClick={() => void handleTest()}
        >
          {testing ? <LoaderCircle className="size-4 animate-spin" /> : null}
          {intl.formatMessage({ id: "chatAccess.detail.test" })}
        </Button>
        <Button
          type="button"
          size="lg"
          disabled={!pluginReady || saving}
          onClick={() => void handleSaveConfig()}
        >
          {saving ? <LoaderCircle className="size-4 animate-spin" /> : null}
          {intl.formatMessage({ id: "chatAccess.detail.save" })}
        </Button>
      </div>
      {testResult ? (
        <div
          className={cn(
            "rounded-md px-3 py-2 text-ui-base",
            testResult.ok
              ? "bg-success-surface text-success-surface-foreground"
              : "bg-destructive-surface text-destructive-surface-foreground",
          )}
        >
          {testResult.message}
        </div>
      ) : null}

      <SettingsGroupCard>
        <SettingsRow
          label={intl.formatMessage({ id: "chatAccess.binding.title" })}
          description={
            bot.providerUserId
              ? intl.formatMessage(
                  { id: "chatAccess.binding.bound" },
                  { name: bot.displayName || bot.providerUserId, id: bot.providerUserId },
                )
              : intl.formatMessage({ id: "chatAccess.binding.unboundDescription" })
          }
          control={
            bot.providerUserId ? (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={saving}
                  onClick={() => void handleUnbind()}
                >
                  {intl.formatMessage({ id: "chatAccess.binding.unbind" })}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={saving}
                  onClick={() => void handleCreateBindCode()}
                >
                  {intl.formatMessage({ id: "chatAccess.binding.rebind" })}
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={saving || !pluginReady}
                onClick={() => void handleCreateBindCode()}
              >
                {intl.formatMessage({ id: "chatAccess.binding.create" })}
              </Button>
            )
          }
          detail={
            bindCode ? (
              <div className="rounded-lg border border-border bg-card px-3 py-3">
                <div className="text-ui-sm text-foreground-subtle">
                  {intl.formatMessage({ id: "chatAccess.binding.description" })}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <code className="rounded-md bg-surface px-3 py-1.5 font-mono text-ui-base text-foreground">
                    /bind {bindCode.code}
                  </code>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={bindExpired}
                    onClick={() => void copyBindCommand()}
                  >
                    <Copy className="size-3.5" />
                    {intl.formatMessage({ id: "chatAccess.binding.copy" })}
                  </Button>
                </div>
                <div className="mt-2 text-ui-sm text-foreground-subtle">
                  {bindExpired
                    ? intl.formatMessage({ id: "chatAccess.binding.expired" })
                    : intl.formatMessage(
                        { id: "chatAccess.binding.remaining" },
                        { seconds: String(Math.max(0, Math.ceil(bindRemainingMs / 1000))) },
                      )}
                </div>
              </div>
            ) : undefined
          }
        />
        <SettingsRow
          label={intl.formatMessage({ id: "chatAccess.detail.name" })}
          control={
            <Input
              size="lg"
              aria-label={intl.formatMessage({ id: "chatAccess.detail.name" })}
              value={nameDraft}
              disabled={saving}
              onChange={(event) => setNameDraft(event.currentTarget.value)}
              onBlur={() => {
                const name = nameDraft.trim() || plugin?.name || bot.id;
                if (name === bot.name) {
                  if (nameDraft !== name) setNameDraft(name);
                  return;
                }
                void saveBotPatch({ name });
              }}
              className="w-48"
            />
          }
        />
      </SettingsGroupCard>

      <SettingsGroupCard>
        <WorkspaceAccessControl
          value={bot.allowedWorkspaces}
          workspaceRefs={workspaceRefs}
          disabled={saving}
          onChange={(allowedWorkspaces) => void saveBotPatch({ allowedWorkspaces })}
        />
        <ReplyModeRow
          value={bot.replyMode}
          disabled={saving}
          onChange={(replyMode) => void saveBotPatch({ replyMode })}
        />
      </SettingsGroupCard>

      <SettingsGroupCard>
        <SettingsRow
          label={intl.formatMessage({ id: "chatAccess.detail.pluginInfo" })}
          description={`${bot.pluginId ?? "-"}${plugin?.version ? ` · v${plugin.version}` : ""}`}
          control={
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!pluginsDir || !platform.openInFileManager}
              onClick={() => void platform.openInFileManager(pluginsDir)}
            >
              <FolderOpen className="size-3.5" />
              {intl.formatMessage({ id: "chatAccess.actions.openDirectory" })}
            </Button>
          }
        />
        <SettingsRow
          label={intl.formatMessage({ id: "chatAccess.detail.dangerTitle" })}
          description={intl.formatMessage({ id: "chatAccess.detail.dangerDescription" })}
          control={
            <Button type="button" variant="destructive" size="lg" onClick={onDelete}>
              <Trash2 className="size-4" />
              {intl.formatMessage({ id: "chatAccess.delete.confirm" })}
            </Button>
          }
        />
      </SettingsGroupCard>
    </div>
  );
}
