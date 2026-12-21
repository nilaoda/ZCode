/**
 * 聊天渠道插件公开契约：清单、描述符、Schema 包、归一化消息与 stdio JSON-RPC 参数/结果 schema。
 * 具体定义集中在 index.ts，contract.ts 仅作为 managed 模块的契约入口转出。
 */
export {
  CHAT_CHANNEL_PLUGIN_API_VERSION,
  chatChannelPluginConfigValueSchema,
  chatChannelPluginConfigFieldTypeSchema,
  chatChannelPluginConfigFieldSchema,
  chatChannelPluginManifestSchema,
  chatChannelPluginCapabilities,
  chatChannelStatusSchema,
  chatChannelInitializeParamsSchema,
  chatChannelTestResultSchema,
  chatChannelInboundMessageParamsSchema,
  chatChannelInboundMessageResultSchema,
  chatChannelOutboundSendParamsSchema,
  chatChannelOutboundSendErrorSchema,
  chatChannelOutboundSendResultSchema,
  chatChannelStatusNotificationSchema,
  chatChannelLogNotificationSchema,
} from "./index.js";
export type {
  ChatChannelPluginConfigValue,
  ChatChannelPluginConfigFieldType,
  ChatChannelPluginConfigField,
  ChatChannelPluginManifest,
  ChatChannelPluginStatus,
  ChatChannelPluginDescriptor,
  ChatChannelPluginListResult,
  ChatChannelSchemaBundleFile,
  ChatChannelSchemaBundle,
  ChatChannelStatus,
  ChatChannelInitializeParams,
  ChatChannelTestResult,
  ChatChannelInboundMessageParams,
  ChatChannelInboundMessageResult,
  ChatChannelOutboundSendParams,
  ChatChannelOutboundSendResult,
  ChatChannelStatusNotification,
  ChatChannelLogNotification,
} from "./index.js";
