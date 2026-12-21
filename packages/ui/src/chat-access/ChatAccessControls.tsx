import { Check } from "lucide-react";
import type { BotReplyGranularity, BotRuntimeInfo, BotWorkspaceRef } from "@zcode/shared";
import {
  ALL_BOT_WORKSPACES,
  getSupportedBotReplyGranularities,
  normalizeBotReplyGranularity,
} from "@zcode/shared";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl, type IntlInstance } from "@/i18n/IntlProvider.js";
import { SettingsRow } from "@/settings/SettingsPageParts.js";

export function isAllWorkspacesAllowed(allowedWorkspaces: readonly string[]): boolean {
  return allowedWorkspaces.length === 0 || allowedWorkspaces.includes(ALL_BOT_WORKSPACES);
}

export function runtimeStatusLabel(
  intl: IntlInstance,
  runtime: BotRuntimeInfo | undefined,
  enabled: boolean,
): string {
  if (!enabled) return intl.formatMessage({ id: "chatAccess.status.disabled" });
  const status = runtime?.status ?? "idle";
  return intl.formatMessage({ id: `chatAccess.status.${status}` });
}

export function runtimeDotClass(runtime: BotRuntimeInfo | undefined, enabled: boolean): string {
  if (!enabled) return "bg-foreground-subtlest";
  switch (runtime?.status) {
    case "connected":
      return "bg-success";
    case "polling":
      return "bg-warning";
    case "error":
      return "bg-destructive";
    default:
      return "bg-foreground-subtlest";
  }
}

export function WorkspaceAccessControl({
  value,
  workspaceRefs,
  disabled,
  onChange,
}: {
  value: string[];
  workspaceRefs: readonly BotWorkspaceRef[];
  disabled?: boolean;
  onChange: (next: string[]) => void;
}) {
  const { intl } = useZCodeIntl();
  const allAllowed = isAllWorkspacesAllowed(value);
  const selectedIds = allAllowed ? workspaceRefs.map((workspace) => workspace.id) : value;
  const allowedCount = selectedIds.filter((id) =>
    workspaceRefs.some((workspace) => workspace.id === id),
  ).length;
  return (
    <SettingsRow
      label={intl.formatMessage({ id: "chatAccess.workspaces.title" })}
      description={intl.formatMessage(
        {
          id: allAllowed
            ? "chatAccess.workspaces.allDescription"
            : "chatAccess.workspaces.selectedDescription",
        },
        { count: String(allAllowed ? workspaceRefs.length : allowedCount) },
      )}
      control={
        <Select
          value={allAllowed ? "all" : "selected"}
          disabled={disabled || workspaceRefs.length === 0}
          onValueChange={(next) => {
            if (next === "all") onChange([ALL_BOT_WORKSPACES]);
            else onChange([workspaceRefs[0]?.id ?? ALL_BOT_WORKSPACES]);
          }}
        >
          <SelectTrigger
            size="lg"
            className="w-40 justify-between"
            aria-label={intl.formatMessage({ id: "chatAccess.workspaces.title" })}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">
              {intl.formatMessage({ id: "chatAccess.workspaces.mode.all" })}
            </SelectItem>
            <SelectItem value="selected">
              {intl.formatMessage({ id: "chatAccess.workspaces.mode.selected" })}
            </SelectItem>
          </SelectContent>
        </Select>
      }
      detail={
        allAllowed ? null : (
          <div className="rounded-lg bg-background p-1">
            <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
              {workspaceRefs.length === 0 ? (
                <div className="px-2 py-2 text-ui-base text-foreground-subtle">
                  {intl.formatMessage({ id: "chatAccess.workspaces.empty" })}
                </div>
              ) : (
                workspaceRefs.map((workspace) => {
                  const checked = value.includes(workspace.id);
                  return (
                    <button
                      key={workspace.id}
                      type="button"
                      disabled={disabled}
                      title={workspace.label}
                      className="flex min-w-0 items-center gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-60"
                      onClick={() => {
                        const next = checked
                          ? value.filter((id) => id !== workspace.id)
                          : [...new Set([...value, workspace.id])];
                        onChange(next.length > 0 ? next : [workspace.id]);
                      }}
                    >
                      <span
                        className={cn(
                          "flex size-4 shrink-0 items-center justify-center rounded-sm border",
                          checked
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-input-border bg-input text-transparent",
                        )}
                      >
                        <Check className="size-3" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-ui-base font-medium text-foreground">
                          {workspace.label}
                        </span>
                        <span className="block truncate font-mono text-ui-xs text-foreground-subtlest">
                          {workspace.workspacePath}
                        </span>
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )
      }
    />
  );
}

export function ReplyModeRow({
  value,
  disabled,
  onChange,
}: {
  value: BotReplyGranularity;
  disabled?: boolean;
  onChange: (value: BotReplyGranularity) => void;
}) {
  const { intl } = useZCodeIntl();
  const options = getSupportedBotReplyGranularities("plugin");
  return (
    <SettingsRow
      label={intl.formatMessage({ id: "chatAccess.replyMode.title" })}
      description={intl.formatMessage({ id: "chatAccess.replyMode.description" })}
      control={
        <Select
          value={value}
          disabled={disabled}
          onValueChange={(next) =>
            onChange(normalizeBotReplyGranularity("plugin", next as BotReplyGranularity))
          }
        >
          <SelectTrigger
            size="lg"
            className="w-48 justify-between"
            aria-label={intl.formatMessage({ id: "chatAccess.replyMode.title" })}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option} value={option}>
                {intl.formatMessage({ id: `chatAccess.replyMode.${option}` })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  );
}
