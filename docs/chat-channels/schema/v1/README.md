# ZCode Local 聊天渠道插件适配协议 v1

ZCode 启动插件目录里 channel.json 的 command，工作目录固定为插件目录，不经过 shell。
双方通过 stdin/stdout 交换 UTF-8 NDJSON（每行一个 JSON-RPC 2.0 对象）。
stderr 只用于诊断日志，stdout 只能输出协议帧。单帧上限 4 MiB。
请求可以双向发起；处理对方请求时不能阻塞读取 stdin，因为宿主在处理 inbound.message 期间可能反向调用 outbound.send。

## 方法

Host -> Adapter:
- initialize(params, 10s timeout): apiVersion, pluginId, connectionId, config, secrets, dataPath, locale.
- test(params {}, 15s timeout): result { ok, message? }.
- outbound.send(params, 30s timeout): messageId, conversationId, userId, text, replyToMessageId?.
  超长文本由适配器按聊天工具限制拆分。相同 messageId 必须幂等。
  宿主对 retryable=true、超时或传输错误最多重试 3 次（0/500/1500ms）。
- shutdown(params {}, 2s timeout): 宿主随后终止进程。

Adapter -> Host:
- inbound.message(params): messageId, userId, conversationId, text, attachments?, displayName?, createdAt?, replyToMessageId?.
  text 与 attachments 至少有一项非空。
  attachments 最多 4 个图片附件：{ id, kind: "image", filename, mimeType, sizeBytes?, dataBase64? | localPath? }。
  图片只能通过 dataBase64（单帧 4 MiB 内）或同机 localPath 提供，不支持 downloadUrl，宿主不会发起网络下载。
  声明 image 能力需要在 channel.json 的 capabilities 中包含 "image"。
  宿主返回 { ok: true, duplicate? } 后才能推进游标/删除待发队列。
  宿主内部失败返回 JSON-RPC error（-32000，data.retryable=true）。
- status(notification): { status: connecting|connected|reconnecting|error|disconnected, message? }.
  适配器负责自身重连，重连中发 reconnecting，不要退出进程。
- log(notification): { level: debug|info|warn|error, message, data? }。禁止记录密钥和消息正文。

未知通知忽略；未知请求方法返回 -32601；参数非法返回 -32602。
进程退出或 initialize 失败时宿主按 1s/2s/4s... 最长 30s 退避重启（仅启用的接入）。
