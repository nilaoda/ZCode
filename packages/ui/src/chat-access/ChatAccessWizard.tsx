import { Bot, Copy, Download, FolderOpen, LoaderCircle, RefreshCw } from "lucide-react";
import {
  ALL_BOT_WORKSPACES,
  BOT_BIND_CODE_TTL_MS,
  normalizeBotReplyGranularity,
  type BotConfig,
  type BotReplyGranularity,
  type BotWorkspaceRef,
  type ChatChannelPluginDescriptor,
} from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { ChannelConfigForm } from "./ChannelConfigForm.js";
import { ReplyModeRow, WorkspaceAccessControl } from "./ChatAccessControls.js";

export interface WizardState {
  step: 1 | 2 | 3 | 4;
  pluginId?: string;
  configDraft: Record<string, string | boolean>;
  secrets: Record<string, string>;
  testResult: { ok: boolean; message: string } | null;
  testing: boolean;
  saving: boolean;
  error: string | null;
  botId?: string;
  bindCode?: { code: string; expiresAt: number };
  nameDraft: string;
  allowedWorkspaces: string[];
  replyMode: BotReplyGranularity;
}

export function createEmptyWizard(): WizardState {
  return {
    step: 1,
    configDraft: {},
    secrets: {},
    testResult: null,
    testing: false,
    saving: false,
    error: null,
    nameDraft: "",
    allowedWorkspaces: [ALL_BOT_WORKSPACES],
    replyMode: normalizeBotReplyGranularity("plugin", undefined),
  };
}

export interface ChatAccessWizardProps {
  wizard: WizardState;
  plugins: readonly ChatChannelPluginDescriptor[];
  pluginsDir: string;
  pluginsRefreshing: boolean;
  workspaceRefs: readonly BotWorkspaceRef[];
  wizardPlugin: ChatChannelPluginDescriptor | null;
  wizardSavedBot: BotConfig | null;
  bindExpired: boolean;
  bindRemainingMs: number;
  onCancel: () => void;
  onOpenDirectory: () => void;
  onOpenSchema: () => void;
  onRescan: () => void;
  onChoosePlugin: (plugin: ChatChannelPluginDescriptor) => void;
  onUpdateWizard: (updater: (current: WizardState) => WizardState) => void;
  onTestAndContinue: () => void;
  onRegenerateBindCode: () => void;
  onCopyBindCommand: () => void;
  onFinish: () => void;
}

export function ChatAccessWizard({
  wizard,
  plugins,
  pluginsDir,
  pluginsRefreshing,
  workspaceRefs,
  wizardPlugin,
  wizardSavedBot,
  bindExpired,
  bindRemainingMs,
  onCancel,
  onOpenDirectory,
  onOpenSchema,
  onRescan,
  onChoosePlugin,
  onUpdateWizard,
  onTestAndContinue,
  onRegenerateBindCode,
  onCopyBindCommand,
  onFinish,
}: ChatAccessWizardProps) {
  const { intl } = useZCodeIntl();
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-ui-lg font-medium text-foreground">
            {intl.formatMessage({ id: "chatAccess.wizard.title" })}
          </div>
          <div className="mt-1 text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: `chatAccess.wizard.step.${wizard.step}` })}
          </div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={wizard.testing || wizard.saving}
          onClick={() => void onCancel()}
        >
          {intl.formatMessage({ id: "common.cancel" })}
        </Button>
      </div>

      {wizard.error ? (
        <div className="rounded-md bg-destructive-surface px-3 py-2 text-ui-base text-destructive-surface-foreground">
          {wizard.error}
        </div>
      ) : null}

      {wizard.step === 1 ? (
        <div className="space-y-3">
          <div className="text-ui-base leading-6 text-foreground-subtle">
            {intl.formatMessage({ id: "chatAccess.wizard.choosePluginDescription" })}
          </div>
          {plugins.length === 0 ? (
            <div className="space-y-3 rounded-lg border border-border bg-card px-4 py-5">
              <div className="text-ui-base text-foreground-subtle">
                {intl.formatMessage({ id: "chatAccess.plugins.empty" })}
              </div>
              {pluginsDir ? (
                <div className="break-all rounded-md bg-surface px-3 py-2 font-mono text-ui-xs text-foreground-subtle">
                  {pluginsDir}
                </div>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={() => void onOpenDirectory()}
                >
                  <FolderOpen className="size-4" />
                  {intl.formatMessage({ id: "chatAccess.actions.openDirectory" })}
                </Button>
                <Button type="button" variant="outline" size="lg" onClick={() => onOpenSchema()}>
                  <Download className="size-4" />
                  {intl.formatMessage({ id: "chatAccess.actions.downloadSchema" })}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  disabled={pluginsRefreshing}
                  onClick={() => void onRescan}
                >
                  {pluginsRefreshing ? (
                    <LoaderCircle className="size-4 animate-spin" />
                  ) : (
                    <RefreshCw className="size-4" />
                  )}
                  {intl.formatMessage({ id: "chatAccess.plugins.rescan" })}
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {plugins.map((plugin) => {
                const available = plugin.status === "ok";
                return (
                  <button
                    key={`${plugin.pluginDir}:${plugin.id}`}
                    type="button"
                    disabled={!available}
                    onClick={() => onChoosePlugin(plugin)}
                    className={cn(
                      "flex items-start gap-3 rounded-lg border border-card-border bg-card px-3 py-3 text-left transition-colors",
                      available
                        ? "hover:border-input-border-focused hover:bg-surface-hover"
                        : "cursor-not-allowed opacity-60",
                    )}
                  >
                    <Bot className="mt-0.5 size-5 shrink-0 text-foreground-subtle" />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2 text-ui-base font-medium text-foreground">
                        {plugin.name}
                        {plugin.version ? (
                          <span className="text-ui-xs font-normal text-foreground-subtlest">
                            v{plugin.version}
                          </span>
                        ) : null}
                      </span>
                      <span className="mt-1 block font-mono text-ui-xs text-foreground-subtlest">
                        {plugin.id}
                      </span>
                      {plugin.description ? (
                        <span className="mt-1 block text-ui-sm leading-5 text-foreground-subtle">
                          {plugin.description}
                        </span>
                      ) : null}
                      {!available ? (
                        <span className="mt-1 block text-ui-sm text-warning-surface-foreground">
                          {plugin.error ??
                            intl.formatMessage({ id: "chatAccess.plugins.incompatible" })}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {wizard.step === 2 && wizardPlugin ? (
        <div className="space-y-4">
          <div className="text-ui-base leading-6 text-foreground-subtle">
            {intl.formatMessage({ id: "chatAccess.wizard.configDescription" })}
          </div>
          <ChannelConfigForm
            fields={wizardPlugin.config}
            configDraft={wizard.configDraft}
            secretDraft={wizard.secrets}
            savedSecretKeys={wizardSavedBot?.pluginSecretKeys}
            disabled={wizard.testing || wizard.saving}
            onConfigChange={(key, value) =>
              onUpdateWizard((current) =>
                current
                  ? {
                      ...current,
                      configDraft: { ...current.configDraft, [key]: value },
                      testResult: null,
                    }
                  : current,
              )
            }
            onSecretChange={(key, value) =>
              onUpdateWizard((current) =>
                current
                  ? {
                      ...current,
                      secrets: { ...current.secrets, [key]: value },
                      testResult: null,
                    }
                  : current,
              )
            }
          />
          {wizard.testResult ? (
            <div
              className={cn(
                "rounded-md px-3 py-2 text-ui-base",
                wizard.testResult.ok
                  ? "bg-success-surface text-success-surface-foreground"
                  : "bg-destructive-surface text-destructive-surface-foreground",
              )}
            >
              {wizard.testResult.message}
            </div>
          ) : null}
          <div className="flex flex-wrap justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={wizard.testing || wizard.saving}
              onClick={() =>
                onUpdateWizard((current) =>
                  current ? { ...current, step: 1, error: null, testResult: null } : current,
                )
              }
            >
              {intl.formatMessage({ id: "chatAccess.wizard.back" })}
            </Button>
            <Button
              type="button"
              size="lg"
              disabled={wizard.testing || wizard.saving}
              onClick={() => void onTestAndContinue()}
            >
              {wizard.testing || wizard.saving ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : null}
              {intl.formatMessage({ id: "chatAccess.wizard.testAndContinue" })}
            </Button>
          </div>
        </div>
      ) : null}

      {wizard.step === 2 && !wizardPlugin ? (
        <div className="space-y-3">
          <div className="text-ui-base text-warning-surface-foreground">
            {intl.formatMessage({ id: "chatAccess.wizard.pluginUnavailable" })}
          </div>
          <Button
            type="button"
            variant="outline"
            size="lg"
            onClick={() =>
              onUpdateWizard((current) =>
                current ? { ...current, step: 1, error: null } : current,
              )
            }
          >
            {intl.formatMessage({ id: "chatAccess.wizard.back" })}
          </Button>
        </div>
      ) : null}

      {wizard.step === 3 && wizard.bindCode ? (
        <div className="space-y-4">
          <div className="text-ui-base leading-6 text-foreground-subtle">
            {intl.formatMessage({ id: "chatAccess.binding.description" })}
          </div>
          <div className="rounded-lg border border-border bg-card px-4 py-4">
            <div className="text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "chatAccess.binding.commandLabel" })}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <code className="rounded-md bg-surface px-3 py-1.5 font-mono text-ui-lg text-foreground">
                /bind {wizard.bindCode.code}
              </code>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={bindExpired}
                onClick={() => void onCopyBindCommand()}
              >
                <Copy className="size-3.5" />
                {intl.formatMessage({ id: "chatAccess.binding.copy" })}
              </Button>
            </div>
            <div className="mt-3 text-ui-sm text-foreground-subtle">
              {bindExpired
                ? intl.formatMessage({ id: "chatAccess.binding.expired" })
                : intl.formatMessage(
                    { id: "chatAccess.binding.remaining" },
                    { seconds: String(Math.max(0, Math.ceil(bindRemainingMs / 1000))) },
                  )}
            </div>
            <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-secondary">
              <div
                className="h-full bg-primary transition-[width]"
                style={{
                  width: `${Math.max(0, Math.min(100, (bindRemainingMs / BOT_BIND_CODE_TTL_MS) * 100))}%`,
                }}
              />
            </div>
            <div className="mt-4 flex justify-end">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!bindExpired && bindRemainingMs > 0}
                onClick={() => void onRegenerateBindCode()}
              >
                {intl.formatMessage({ id: "chatAccess.binding.regenerate" })}
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {wizard.step === 3 && !wizard.bindCode ? (
        <div className="space-y-3">
          <Button
            type="button"
            variant="outline"
            size="lg"
            onClick={() => void onRegenerateBindCode()}
          >
            {intl.formatMessage({ id: "chatAccess.binding.regenerate" })}
          </Button>
        </div>
      ) : null}

      {wizard.step === 4 && wizardSavedBot ? (
        <div className="space-y-4">
          <div className="text-ui-base leading-6 text-foreground-subtle">
            {intl.formatMessage({ id: "chatAccess.wizard.finalDescription" })}
          </div>
          <SettingsGroupCard>
            <SettingsRow
              label={intl.formatMessage({ id: "chatAccess.detail.name" })}
              control={
                <Input
                  size="lg"
                  aria-label={intl.formatMessage({ id: "chatAccess.detail.name" })}
                  value={wizard.nameDraft}
                  onChange={(event) =>
                    onUpdateWizard((current) =>
                      current ? { ...current, nameDraft: event.currentTarget.value } : current,
                    )
                  }
                  className="w-48"
                />
              }
            />
          </SettingsGroupCard>
          <SettingsGroupCard>
            <WorkspaceAccessControl
              value={wizard.allowedWorkspaces}
              workspaceRefs={workspaceRefs}
              disabled={wizard.saving}
              onChange={(allowedWorkspaces) =>
                onUpdateWizard((current) => (current ? { ...current, allowedWorkspaces } : current))
              }
            />
            <ReplyModeRow
              value={wizard.replyMode}
              disabled={wizard.saving}
              onChange={(replyMode) =>
                onUpdateWizard((current) => (current ? { ...current, replyMode } : current))
              }
            />
          </SettingsGroupCard>
          <div className="flex justify-end">
            <Button
              type="button"
              size="lg"
              disabled={wizard.saving}
              onClick={() => void onFinish()}
            >
              {wizard.saving ? <LoaderCircle className="size-4 animate-spin" /> : null}
              {intl.formatMessage({ id: "chatAccess.wizard.finish" })}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
