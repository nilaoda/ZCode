# 聊天渠道运行时可靠性与可观测性

## 产品规则与边界

- 宿主处理 `inbound.message` 失败时返回 JSON-RPC error；`error.data` 必须包含机器可读的 `kind`、`retryable`、`selfHeal`，可选 `detail`。`message` 只用于展示，插件不得依赖其文案。
- `kind` 取值：`host_runtime_gone`、`host_busy`、`config_invalid`、`provider_failed`、`plugin_protocol`。
- `retryable: true` 当且仅当同一条消息稍后重投可能成功；不可恢复错误必须返回 `false`，避免插件无限重投卡住游标。`selfHeal` 为 `null`、`restart_process` 或 `wait`。
- 宿主向适配器发送 `outbound.send` 时，结果 `{ ok:false, error.retryable }` 与 JSON-RPC error 的 `data.retryable` 共同决定重试；超时和传输错误仍按现有 0/500/1500ms 最多 3 次重试。
- 每次用户消息到回包的实际投递尝试（成功、跳过或失败）都写一条结构化宿主日志：`bot=<botId> turn=<turnId> delivery=<deliveryId> result=ok|skipped(reason)|failed(kind)`。日志不包含消息正文、密钥或用户凭证。
- 跳过必须带原因（如 `authorize_rejected`、`unauthorized`、`disposed`、`previous_failure`、`group_authorized_changed`、`provider_unavailable`）。失败与跳过写入运行时 `deliveryError` 与 `deliveryErrorKind`；任意一次成功投递无条件清除 `deliveryError` 与 `deliveryErrorKind`，无需重启或开关接入。
- 单聊任务终态仍保留可重试的回退消息；`BotRuntimeInfo.deliveryRetryId` 存在时，聊天接入详情页提供「重试发送」按钮并调用 `retryPrivateDelivery`。重试成功后清除错误与重试入口；失败保留入口并显示错误。
- 宿主在 `task_run_started` 时向当前渠道插件进程发送 `turn_started` 通知（best-effort，不阻塞任务运行），字段为 `turnId`、`taskId`，可选 `conversationId`、`userId`。
- `initialize` 增加可选身份信息：`providerUserId`、`displayName` 与 `binding { conversationId, chatType, chatId }`。渠道插件按单会话绑定处理，`chatType` 固定为 `private`，`binding.chatId` 与 `conversationId` 一致；未绑定时省略对应字段。身份信息变化参与运行指纹，下次启动/刷新重新初始化。
- 插件 `log` 通知按原级别转发到宿主日志并带 `[plugin:<pluginId>]` 前缀（`error` 不得降级为 `warn`），`data` 一并记录；非法 `log` 通知写 warn。
- 发送门禁失败时写一行结构化 warn 日志，包含 `botId`、`hasRuntime`、`hasProcess`、`processExited`、`controllerAborted`、`pid` 与 `event=chat_channel.send_gate_failed`。
- 所有新增协议字段保持 `apiVersion: 1` 向后兼容；不引入网络请求，不记录聊天正文。

## 所有者与事件顺序

- `packages/shared/src/chat-channels` 持有协议 schema 与错误 data 类型；`adapterProcess.ts` 持有 JSON-RPC 错误序列化与适配器进程桥接；`runtime.ts` 持有进程生命周期、门禁、初始化参数与通知；`botsService.ts` 持有投递结果、运行时状态与重试入口；`BotDetailPanel` 只提供 UI 操作。
- 入站错误链：`botsService.processProviderCallback` → `runtime.onInboundMessage`（结构化宿主错误）→ `adapterProcess` 序列化为 JSON-RPC error `data` → 插件按 `kind`/`retryable` 分支。

```text
adapter inbound.message
  -> Host processProviderCallback
       ok=true  -> { ok:true, duplicate? }
       ok=false -> ChatChannelHostError(kind, retryable, selfHeal, detail)
       throw    -> ChatChannelHostError 原样 / 其他异常 provider_failed false
  -> adapterProcess JSON-RPC error (-32000/-32602, data{kind,retryable,selfHeal,detail?})
```

- 投递链：`botsService.sendOutbound` 是唯一直实发送入口；成功清 `deliveryError` 并写 `result=ok`，失败写 `result=failed(kind)` 和 `deliveryError`，跳过写 `result=skipped(reason)`。`retryPrivateDelivery` 复用同一 `sendOutbound` 路径。

```text
task/command reply -> sendOutbound -> adapter.send
                         ├─ ok      -> log result=ok, clear deliveryError/Kind
                         ├─ failed  -> log result=failed(kind), set deliveryError/Kind
                         └─ skipped -> log result=skipped(reason), set deliveryError/Kind
terminal private failure -> failedPrivateDeliveries + deliveryRetryId -> UI retry -> sendOutbound
```

## 验收

- 插件调用 `inbound.message` 且宿主抛出带 `host_runtime_gone` 的错误时，返回体 `data.kind === "host_runtime_gone"`、`data.retryable === false`、`data.selfHeal === "restart_process"`；修改错误文案不影响断言。
- 宿主暂时忙（`retryable: true`）返回 `kind: "host_busy"` 且 `retryable: true`；不可恢复错误不返回 `retryable: true`。
- 插件 `outbound.send` 失败：宿主日志出现 `result=failed(...)`，运行时状态出现 `deliveryError` 与 `deliveryErrorKind`；后续成功投递后两者自动清空。
- 跳过路径（授权失效、接入停用/已释放、前次失败等）在日志中都有明确的 `skipped(reason)`，不再静默返回。
- 存在 `deliveryRetryId` 时，聊天接入详情页显示「重试发送」；调用 `retryPrivateDelivery` 成功后错误与入口消失。
- `initialize` 收到 `providerUserId`、`displayName` 与 `binding`（有绑定时）；`turn_started` 通知在任务开始时可被插件观察到。
- 插件 `log` 通知在宿主日志可见且带 `[plugin:<id>]` 前缀；门禁失败产生包含全部诊断字段的结构化日志。
