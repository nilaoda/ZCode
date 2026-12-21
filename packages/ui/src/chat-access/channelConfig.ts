import type { ChatChannelPluginConfigField, ChatChannelPluginConfigValue } from "@zcode/shared";

export type ChannelConfigDraft = Record<string, string | boolean>;

export function createChannelConfigDraft(
  fields: readonly ChatChannelPluginConfigField[],
  config?: Record<string, ChatChannelPluginConfigValue>,
): ChannelConfigDraft {
  const draft: ChannelConfigDraft = {};
  for (const field of fields) {
    if (field.type === "secret") continue;
    const value = config?.[field.key] ?? field.default;
    if (field.type === "boolean") {
      draft[field.key] = typeof value === "boolean" ? value : false;
    } else if (value === undefined) {
      draft[field.key] = "";
    } else {
      draft[field.key] = String(value);
    }
  }
  return draft;
}

export function buildChannelPluginConfig(
  fields: readonly ChatChannelPluginConfigField[],
  draft: ChannelConfigDraft,
): Record<string, ChatChannelPluginConfigValue> {
  const result: Record<string, ChatChannelPluginConfigValue> = {};
  for (const field of fields) {
    if (field.type === "secret") continue;
    const value = draft[field.key];
    if (field.type === "boolean") {
      result[field.key] = value === true;
      continue;
    }
    const text = typeof value === "string" ? value : "";
    if (text === "" && field.required !== true) continue;
    if (field.type === "number") {
      const parsed = Number(text);
      result[field.key] = Number.isFinite(parsed) && text.trim() !== "" ? parsed : text;
    } else {
      result[field.key] = text;
    }
  }
  return result;
}

export function collectChannelPluginSecrets(
  fields: readonly ChatChannelPluginConfigField[],
  secrets: Record<string, string>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const field of fields) {
    if (field.type !== "secret") continue;
    const value = secrets[field.key];
    if (typeof value === "string" && value.trim()) {
      result[field.key] = value;
    }
  }
  return result;
}

export function formatChannelAccessError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(error);
}
