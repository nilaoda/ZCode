import type { ChatChannelPluginManifest } from "./index.js";

/** 渠道插件清单最小示例；字段与 manifest.schema.json 保持一致。 */
export const exampleChatChannelManifest: ChatChannelPluginManifest = {
  id: "internal-chat",
  name: "内部聊天",
  version: "0.1.0",
  apiVersion: 1,
  capabilities: ["text"],
  command: ["node", "adapter.js"],
};
