import type { BotConfig, BotInboundMessage, BotOutboundMessage } from "@zcode/shared";
import { chatChannelInboundMessageParamsSchema } from "@zcode/shared";
import type { BotChannelPluginRuntime } from "../channelPlugins/runtime.js";
import type { BotProviderAdapter } from "./types.js";

interface PluginProviderDeps {
  runtime: BotChannelPluginRuntime;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parsePluginCallback(payload: unknown): BotInboundMessage[] {
  if (!isRecord(payload)) return [];
  const botId = typeof payload.botId === "string" ? payload.botId : "";
  const rawMessage = isRecord(payload.message) ? payload.message : null;
  if (!botId || !rawMessage) return [];
  const parsed = chatChannelInboundMessageParamsSchema.safeParse(rawMessage);
  if (!parsed.success) return [];
  const message = parsed.data;
  const attachments = message.attachments?.map((attachment) => ({
    id: attachment.id,
    kind: attachment.kind,
    filename: attachment.filename,
    mimeType: attachment.mimeType,
    ...(attachment.sizeBytes !== undefined ? { sizeBytes: attachment.sizeBytes } : {}),
    ...(attachment.dataBase64 ? { dataBase64: attachment.dataBase64 } : {}),
    ...(attachment.localPath ? { localPath: attachment.localPath } : {}),
  }));
  return [
    {
      botId,
      text: message.text,
      ...(attachments?.length ? { attachments } : {}),
      ...(message.createdAt !== undefined ? { receivedAt: message.createdAt } : {}),
      actor: {
        provider: "plugin",
        botId,
        providerUserId: message.userId,
        ...(message.displayName ? { displayName: message.displayName } : {}),
        chatType: "private",
        chatId: message.conversationId,
        providerMessageId: message.messageId,
      },
    },
  ];
}

export function createPluginBotProvider(deps: PluginProviderDeps): BotProviderAdapter {
  return {
    async test(bot: BotConfig) {
      return deps.runtime.testBot(bot);
    },

    async send(bot: BotConfig, message: BotOutboundMessage) {
      await deps.runtime.send(bot, message);
    },

    parseCallback(payload: unknown) {
      return parsePluginCallback(payload);
    },
  };
}
