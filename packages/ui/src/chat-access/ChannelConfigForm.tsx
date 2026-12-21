import type { ReactNode } from "react";
import type { ChatChannelPluginConfigField } from "@zcode/shared";
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Switch } from "@/components/ui/switch.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";

export interface ChannelConfigFormProps {
  fields: readonly ChatChannelPluginConfigField[];
  configDraft: Record<string, string | boolean>;
  secretDraft: Record<string, string>;
  savedSecretKeys?: readonly string[];
  disabled?: boolean;
  onConfigChange: (key: string, value: string | boolean) => void;
  onSecretChange: (key: string, value: string) => void;
}

export function ChannelConfigForm({
  fields,
  configDraft,
  secretDraft,
  savedSecretKeys = [],
  disabled = false,
  onConfigChange,
  onSecretChange,
}: ChannelConfigFormProps) {
  const { intl } = useZCodeIntl();
  if (fields.length === 0) {
    return null;
  }
  return (
    <SettingsGroupCard>
      {fields.map((field) => {
        const value = configDraft[field.key] ?? (field.type === "boolean" ? false : "");
        let control: ReactNode;
        if (field.type === "boolean") {
          control = (
            <Switch
              aria-label={field.label}
              checked={value === true}
              disabled={disabled}
              onCheckedChange={(checked) => onConfigChange(field.key, checked)}
            />
          );
        } else if (field.type === "select") {
          const stringValue = typeof value === "string" ? value : "";
          control = (
            <Select
              value={stringValue || undefined}
              disabled={disabled}
              onValueChange={(next) => onConfigChange(field.key, next)}
            >
              <SelectTrigger size="lg" className="w-48 justify-between" aria-label={field.label}>
                <SelectValue placeholder={field.placeholder ?? field.label} />
              </SelectTrigger>
              <SelectContent>
                {(field.options ?? []).map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          );
        } else if (field.type === "secret") {
          const saved = savedSecretKeys.includes(field.key);
          control = (
            <Input
              type="password"
              size="lg"
              aria-label={field.label}
              autoComplete="off"
              disabled={disabled}
              value={secretDraft[field.key] ?? ""}
              placeholder={
                saved
                  ? intl.formatMessage({ id: "chatAccess.form.secretSaved" })
                  : (field.placeholder ?? field.label)
              }
              onChange={(event) => onSecretChange(field.key, event.currentTarget.value)}
              className="w-48"
            />
          );
        } else if (field.type === "number") {
          control = (
            <Input
              type="number"
              size="lg"
              aria-label={field.label}
              disabled={disabled}
              value={typeof value === "string" ? value : ""}
              placeholder={field.placeholder ?? field.label}
              min={field.min}
              max={field.max}
              onChange={(event) => onConfigChange(field.key, event.currentTarget.value)}
              className="w-48"
            />
          );
        } else {
          control = (
            <Input
              size="lg"
              aria-label={field.label}
              disabled={disabled}
              value={typeof value === "string" ? value : ""}
              placeholder={field.placeholder ?? field.label}
              onChange={(event) => onConfigChange(field.key, event.currentTarget.value)}
              className="w-48"
            />
          );
        }
        return (
          <SettingsRow
            key={field.key}
            label={
              <span className="inline-flex items-center gap-1">
                {field.label}
                {field.required ? <span className="text-destructive">*</span> : null}
              </span>
            }
            description={field.description}
            control={control}
          />
        );
      })}
    </SettingsGroupCard>
  );
}
