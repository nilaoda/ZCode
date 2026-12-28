# 聊天接入（Chat Channels）

Local 版通过“渠道插件”把聊天工具接进 ZCode：ZCode 只提供任务、会话、命令、权限审批和状态管理，具体聊天软件的收发由独立适配器进程实现。

## 产品术语

- 设置页入口：**设置 › 聊天接入**。
- 一个“接入”（内部实现沿用 Bots 的配置结构）对应一个渠道插件配置实例。
- 界面不出现“机器人 / Bot”字样；绑定说明统一使用“在内部聊天工具中，向配置的联系人或群发送绑定命令”。
- ZCode 不关心底层是联系人的单聊还是群会话，只保存适配器上报的 `conversationId` 作为回复目标，`userId` 作为绑定和去重身份。

## 渠道插件目录

```text
<ZCode 数据目录>/.zcode/chat-channels/<plugin-id>/
  channel.json          # 插件清单，按 manifest.schema.json 校验
  adapter.js / adapter  # 渠道插件清单 command 指向的入口
```

插件数据目录（游标、缓存等）由宿主创建并传给适配器：

```text
<ZCode 数据目录>/.zcode/chat-channels-data/<connectionId>/
```

## 协议

- 传输：宿主启动 `channel.json` 的 `command`，工作目录固定为插件目录，不经过 shell；通过 stdin/stdout 传递 NDJSON JSON-RPC 2.0；stderr 仅作诊断日志转发。
- 版本：`apiVersion: 1`，单会话；`capabilities` 至少包含 `"text"`，需要接收聊天图片时增加 `"image"`。
- 宿主 → 适配器请求：`initialize`、`test`、`outbound.send`、`shutdown`。
- 宿主 → 适配器通知：`turn_started`（任务真正开始执行时发送，best-effort，字段 `turnId`、`taskId`，可选 `conversationId`、`userId`）。
- 适配器 → 宿主请求：`inbound.message`。
- 适配器 → 宿主通知：`status`、`log`。
- `initialize` 可选携带绑定身份：`providerUserId`、`displayName`、`binding { conversationId, chatType, chatId }`。当前宿主按单会话绑定处理，`chatType` 固定为 `private`，`binding.chatId` 与 `conversationId` 一致；未绑定时省略相应字段。
- `inbound.message` 可携带 `text` 与最多 4 个 `attachments`（`kind: "image"`）；两者至少一项非空。图片只能通过 `dataBase64`（整帧需在 4 MiB 内）或同机 `localPath` 提供，不支持 `downloadUrl`，宿主不会发起网络下载。
- `inbound.message` 的应答代表宿主已接受该消息（可能 `duplicate: true`）；适配器收到 `ok: true` 后才能推进自己的游标/删除待发记录。宿主失败返回 JSON-RPC error（`-32000`；参数非法 `-32602`、未知方法 `-32601`），`data` 为 `{ kind, retryable, selfHeal, detail? }`。
- `kind` 取值：`host_runtime_gone`、`host_busy`、`config_invalid`、`provider_failed`、`plugin_protocol`；`retryable: true` 当且仅当同一条消息稍后重投可能成功，不可恢复错误必须推进游标；`selfHeal` 为 `null` / `restart_process` / `wait`。
- `outbound.send` 超长文本由适配器按聊天工具限制拆分；相同 `messageId` 重试必须幂等。宿主对 `result.ok=false` 且 `error.retryable=true`、JSON-RPC error `data.retryable=true`、请求超时和传输错误最多重试 3 次（0/500/1500ms）。
- 每次回包投递尝试都会写宿主日志：`bot=<id> turn=<turnId> delivery=<deliveryId> result=ok|skipped(reason)|failed(kind)`；失败/跳过写入 `deliveryError`（带 `deliveryErrorKind`），任意成功投递后自动清除。单聊任务终态失败保留重试入口，聊天接入详情页提供「重试发送」。
- 宿主发送门禁失败时写结构化日志：`event=chat_channel.send_gate_failed` 及 `bot`、`hasRuntime`、`hasProcess`、`processExited`、`controllerAborted`、`pid`。
- 插件 `log` 通知按原级别转发到宿主日志（`[plugin:<id>]` 前缀，含 `data`），`debug` 仅在开发态落盘。
- 进程退出或 `initialize` 失败：宿主将接入标记为错误并按 1s/2s/4s…最长 30s 退避重启（仅启用状态）。
- 单进程崩溃不影响 ZCode 主进程；退出前宿主发送 `shutdown`，2 秒超时后终止进程。

## 绑定与权限

- `/bind <code>` 仍由用户在配置的联系人或群中发送；`code` 30 秒有效。
- 绑定成功后只接受该 `userId` 的 `inbound.message`；其他用户的输入被拒绝。
- `allowedWorkspaces`、`allowedCommands`、`replyMode` 沿用上游 Bots 语义；纯文本渠道只支持编号选项回复，不支持飞书流式卡片。
- 交互：权限审批、`AskUserQuestion`、`ExitPlanMode` 输出为编号文本，用户回复数字或命令完成选择；`0` 取消。
- 图片接收：用户发送的图片会作为 ZCode 任务附件交给主模型或视觉助手；ZCode 回复仍为文本，暂不支持向聊天工具发图。

## 安全与零公网出站

- Local 版不包含 Telegram / 飞书 / Lark / 微信 / Webhook 等公网渠道实现；核心只加载本地渠道插件。
- 插件为可信本地代码，由用户/管理员放入本机目录；ZCode 不自动下载插件，不建立公网连接。
- 插件配置中的 `secret` 字段存 `CredentialService`（JSON 密钥表），不写入 `bot-config.v3.json` 明文；界面不回显密钥值。

## Schema 下载

设置 › 聊天接入 › “渠道插件与 Schema” 弹窗提供 `zcode-chat-channel-schema-v1.zip` 下载，包含：

- `manifest.schema.json`
- `protocol.schema.json`
- `README.md`
- `examples/channel.json`

Schema 资源内嵌在本地服务中，由 `platform.saveFile` 保存，不访问网络。
