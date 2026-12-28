# chat-channel-contract

聊天渠道插件契约（清单 Schema、归一化文本消息、双向 stdio JSON-RPC 参数与结果）。

不变量：

- 协议只有 `apiVersion: 1` 的纯文本/可选图片接收能力；`inbound.message` 的 `conversationId` 是回复目标，`userId` 是绑定与授权身份，`messageId` 是幂等键。
- 清单、RPC 参数与结果均在共享层做严格 zod 校验，Host 与适配器两侧以同一份 schema 为准。
- `inbound.message` 宿主错误携带 `data { kind, retryable, selfHeal, detail? }`；`retryable: true` 仅表示同一条消息稍后重投可能成功。
- `initialize` 可携带绑定身份 `providerUserId`、`displayName`、`binding { conversationId, chatType, chatId }`；`turn_started` 为宿主可选通知。
