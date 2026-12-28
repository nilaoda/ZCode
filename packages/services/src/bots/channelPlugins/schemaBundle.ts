import { PassThrough } from "node:stream";
import { ZipFile } from "yazl";
import {
  CHAT_CHANNEL_PLUGIN_API_VERSION,
  type ChatChannelSchemaBundle,
  type ChatChannelSchemaBundleFile,
} from "@zcode/shared";

const manifestSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "zcode://chat-channel-plugin/manifest/v1",
  title: "ZCode Local chat channel plugin manifest",
  type: "object",
  additionalProperties: false,
  required: ["id", "name", "version", "apiVersion", "command"],
  properties: {
    id: {
      type: "string",
      pattern: "^[a-z0-9][a-z0-9._-]{0,63}$",
      description: "Unique channel plugin id.",
    },
    name: {
      type: "string",
      minLength: 1,
      maxLength: 80,
      description: "Display name shown in ZCode settings.",
    },
    description: {
      type: "string",
      minLength: 1,
      maxLength: 500,
    },
    version: {
      type: "string",
      pattern: "^\\d+\\.\\d+\\.\\d+(?:[-+][0-9A-Za-z.-]+)?$",
      description: "Plugin version (semver).",
    },
    apiVersion: {
      const: CHAT_CHANNEL_PLUGIN_API_VERSION,
      description: "Protocol API version. Must equal 1 for this schema bundle.",
    },
    capabilities: {
      type: "array",
      minItems: 1,
      maxItems: 2,
      uniqueItems: true,
      items: { enum: ["text", "image"] },
      default: ["text"],
      description:
        "Supported capabilities. Text is required; image enables inbound image attachments.",
    },
    command: {
      type: "array",
      minItems: 1,
      maxItems: 32,
      items: { type: "string", minLength: 1, maxLength: 1024 },
      description:
        "Process command line. First item is the executable (PATH or absolute path), remaining items are arguments. Working directory is the plugin directory; no shell is used.",
    },
    config: {
      type: "array",
      maxItems: 32,
      items: { $ref: "#/$defs/configField" },
      description: "Configuration fields rendered by the generic connection form.",
    },
  },
  $defs: {
    configField: {
      type: "object",
      additionalProperties: false,
      required: ["key", "label", "type"],
      properties: {
        key: {
          type: "string",
          pattern: "^[a-zA-Z][a-zA-Z0-9_]{0,31}$",
          description: "Field key; must be unique within config.",
        },
        label: { type: "string", minLength: 1, maxLength: 80 },
        description: { type: "string", maxLength: 200 },
        type: { enum: ["string", "secret", "number", "boolean", "select"] },
        required: { type: "boolean", default: false },
        default: { type: ["string", "number", "boolean"] },
        placeholder: { type: "string", maxLength: 120 },
        pattern: {
          type: "string",
          minLength: 1,
          maxLength: 500,
          description: "ECMAScript regular expression for string fields.",
        },
        min: { type: "number", description: "Inclusive minimum for number fields." },
        max: { type: "number", description: "Inclusive maximum for number fields." },
        options: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["value", "label"],
            properties: {
              value: { type: "string", minLength: 1, maxLength: 200 },
              label: { type: "string", minLength: 1, maxLength: 80 },
            },
          },
          description: "Selectable options; required for type=select and forbidden otherwise.",
        },
      },
      allOf: [
        {
          anyOf: [
            { properties: { type: { const: "select" } }, required: ["options"] },
            {
              properties: { type: { enum: ["string", "secret", "number", "boolean"] } },
              not: { required: ["options"] },
            },
          ],
        },
        {
          anyOf: [
            { properties: { type: { const: "number" } } },
            {
              properties: { type: { enum: ["string", "secret", "boolean", "select"] } },
              allOf: [{ not: { required: ["min"] } }, { not: { required: ["max"] } }],
            },
          ],
        },
        {
          anyOf: [
            { properties: { type: { const: "string" } } },
            {
              properties: { type: { enum: ["secret", "number", "boolean", "select"] } },
              not: { required: ["pattern"] },
            },
          ],
        },
        {
          anyOf: [
            { properties: { type: { const: "secret" } }, not: { required: ["default"] } },
            { properties: { type: { enum: ["string", "number", "boolean", "select"] } } },
          ],
        },
      ],
    },
  },
};

const protocolSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "zcode://chat-channel-plugin/protocol/v1",
  title: "ZCode Local chat channel plugin stdio JSON-RPC protocol",
  description:
    "One UTF-8 JSON-RPC 2.0 object per line over stdin/stdout (NDJSON). Requests may be sent in both directions and must be handled asynchronously. stderr is reserved for diagnostics.",
  "x-transport": {
    framing: "ndjson",
    encoding: "utf-8",
    maxFrameBytes: 4194304,
  },
  "x-timeoutsMs": {
    initialize: 10000,
    test: 15000,
    outboundSend: 30000,
    shutdown: 2000,
  },
  "x-retryPolicy": {
    outboundSend: {
      maxAttempts: 3,
      backoffMs: [0, 500, 1500],
      retryOn: ["result.ok=false with error.retryable=true", "timeout", "transport-error"],
      idempotencyKey: "params.messageId",
    },
  },
  "x-methods": {
    "host->adapter": {
      initialize: { params: "#/$defs/initializeParams", result: "#/$defs/initializeResult" },
      test: { params: "#/$defs/testParams", result: "#/$defs/testResult" },
      "outbound.send": {
        params: "#/$defs/outboundSendParams",
        result: "#/$defs/outboundSendResult",
      },
      shutdown: { params: "#/$defs/shutdownParams", result: "#/$defs/shutdownResult" },
    },
    "adapter->host": {
      "inbound.message": {
        params: "#/$defs/inboundMessageParams",
        result: "#/$defs/inboundMessageResult",
      },
    },
    "host->adapter-notifications": {
      turn_started: { params: "#/$defs/turnStartedParams" },
    },
    "adapter->host-notifications": {
      status: { params: "#/$defs/statusParams" },
      log: { params: "#/$defs/logParams" },
    },
  },
  oneOf: [
    { $ref: "#/$defs/jsonRpcRequest" },
    { $ref: "#/$defs/jsonRpcNotification" },
    { $ref: "#/$defs/jsonRpcSuccessResponse" },
    { $ref: "#/$defs/jsonRpcErrorResponse" },
  ],
  $defs: {
    jsonRpcRequest: {
      type: "object",
      additionalProperties: false,
      required: ["jsonrpc", "id", "method", "params"],
      properties: {
        jsonrpc: { const: "2.0" },
        id: { type: ["string", "number"] },
        method: { type: "string", minLength: 1 },
        params: {},
      },
    },
    jsonRpcNotification: {
      type: "object",
      additionalProperties: false,
      required: ["jsonrpc", "method", "params"],
      properties: {
        jsonrpc: { const: "2.0" },
        method: { type: "string", minLength: 1 },
        params: {},
      },
    },
    jsonRpcSuccessResponse: {
      type: "object",
      additionalProperties: false,
      required: ["jsonrpc", "id", "result"],
      properties: {
        jsonrpc: { const: "2.0" },
        id: { type: ["string", "number", "null"] },
        result: {},
      },
    },
    jsonRpcErrorResponse: {
      type: "object",
      additionalProperties: false,
      required: ["jsonrpc", "id", "error"],
      properties: {
        jsonrpc: { const: "2.0" },
        id: { type: ["string", "number", "null"] },
        error: { $ref: "#/$defs/jsonRpcError" },
      },
    },
    jsonRpcError: {
      type: "object",
      additionalProperties: false,
      required: ["code", "message"],
      properties: {
        code: {
          type: "integer",
          description:
            "-32700 parse error, -32600 invalid request, -32601 method not found, -32602 invalid params, -32000 host business error",
        },
        message: { type: "string" },
        data: {
          type: "object",
          properties: {
            kind: {
              enum: [
                "host_runtime_gone",
                "host_busy",
                "config_invalid",
                "provider_failed",
                "plugin_protocol",
              ],
            },
            retryable: { type: "boolean" },
            selfHeal: { enum: ["restart_process", "wait", null] },
            detail: { type: "object" },
          },
        },
      },
    },
    initializeParams: {
      type: "object",
      additionalProperties: false,
      required: [
        "apiVersion",
        "pluginId",
        "connectionId",
        "config",
        "secrets",
        "dataPath",
        "locale",
      ],
      properties: {
        apiVersion: { const: 1 },
        pluginId: { type: "string", minLength: 1, maxLength: 64 },
        connectionId: { type: "string", minLength: 1, maxLength: 128 },
        config: {
          type: "object",
          additionalProperties: { type: ["string", "number", "boolean"] },
        },
        secrets: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Decrypted secret config fields keyed by field key.",
        },
        dataPath: {
          type: "string",
          minLength: 1,
          description: "Host-created directory for adapter cursor/cache state.",
        },
        locale: { type: "string", minLength: 1, maxLength: 32 },
        providerUserId: {
          type: "string",
          minLength: 1,
          maxLength: 256,
          description: "Bound chat user id when available.",
        },
        displayName: { type: "string", minLength: 1, maxLength: 128 },
        binding: {
          type: "object",
          additionalProperties: false,
          required: ["conversationId", "chatType", "chatId"],
          properties: {
            conversationId: { type: "string", minLength: 1, maxLength: 256 },
            chatType: { enum: ["private", "group"] },
            chatId: { type: "string", minLength: 1, maxLength: 256 },
          },
          description: "Reply conversation binding; chatId matches conversationId.",
        },
      },
    },
    initializeResult: {
      type: "object",
      additionalProperties: false,
      required: ["ok"],
      properties: { ok: { const: true } },
    },
    testParams: { type: "object", additionalProperties: false, properties: {} },
    testResult: {
      type: "object",
      additionalProperties: false,
      required: ["ok"],
      properties: {
        ok: { type: "boolean" },
        message: { type: "string", maxLength: 1000 },
      },
    },
    outboundSendParams: {
      type: "object",
      additionalProperties: false,
      required: ["messageId", "conversationId", "userId", "text"],
      properties: {
        messageId: {
          type: "string",
          minLength: 1,
          maxLength: 128,
          description: "Idempotency key; identical across host retries.",
        },
        conversationId: {
          type: "string",
          minLength: 1,
          maxLength: 256,
          description: "Target conversation id reported by inbound.message.",
        },
        userId: { type: "string", minLength: 1, maxLength: 256 },
        text: { type: "string", maxLength: 1048576 },
        replyToMessageId: { type: "string", minLength: 1, maxLength: 256 },
      },
    },
    outboundSendResult: {
      oneOf: [
        {
          type: "object",
          additionalProperties: false,
          required: ["ok"],
          properties: { ok: { const: true } },
        },
        {
          type: "object",
          additionalProperties: false,
          required: ["ok", "error"],
          properties: {
            ok: { const: false },
            error: {
              type: "object",
              additionalProperties: false,
              required: ["code", "message", "retryable"],
              properties: {
                code: { type: "string", minLength: 1, maxLength: 64 },
                message: { type: "string", minLength: 1, maxLength: 1000 },
                retryable: { type: "boolean" },
              },
            },
          },
        },
      ],
    },
    shutdownParams: { type: "object", additionalProperties: false, properties: {} },
    shutdownResult: {
      type: "object",
      additionalProperties: false,
      required: ["ok"],
      properties: { ok: { const: true } },
    },
    inboundMessageParams: {
      type: "object",
      additionalProperties: false,
      required: ["messageId", "userId", "conversationId", "text"],
      properties: {
        messageId: {
          type: "string",
          minLength: 1,
          maxLength: 256,
          description: "Stable idempotency key; must not change on redelivery.",
        },
        userId: {
          type: "string",
          minLength: 1,
          maxLength: 256,
          description: "Stable sender id used for /bind and authorization.",
        },
        conversationId: {
          type: "string",
          minLength: 1,
          maxLength: 256,
          description: "Conversation target used for replies (person or group).",
        },
        text: {
          type: "string",
          maxLength: 65536,
          description:
            "Plain text; preserve newlines and leading slash commands. May be empty when attachments are present.",
        },
        attachments: {
          type: "array",
          maxItems: 4,
          items: { $ref: "#/$defs/inboundAttachment" },
          description: 'Inbound image attachments; requires manifest capability "image".',
        },
        displayName: { type: "string", minLength: 1, maxLength: 128 },
        createdAt: { type: "integer", description: "Epoch milliseconds." },
        replyToMessageId: { type: "string", minLength: 1, maxLength: 256 },
      },
      anyOf: [
        { properties: { text: { minLength: 1 } }, required: ["text"] },
        { properties: { attachments: { minItems: 1 } }, required: ["attachments"] },
      ],
    },
    inboundAttachment: {
      type: "object",
      additionalProperties: false,
      required: ["id", "kind", "filename", "mimeType"],
      properties: {
        id: { type: "string", minLength: 1, maxLength: 128 },
        kind: { const: "image" },
        filename: { type: "string", minLength: 1, maxLength: 256 },
        mimeType: { type: "string", minLength: 1, maxLength: 128, pattern: "^image/" },
        sizeBytes: { type: "integer", minimum: 0 },
        dataBase64: {
          type: "string",
          minLength: 1,
          maxLength: 3000000,
          description:
            "Inline image bytes as base64. Keep the whole JSON frame under 4 MiB; use localPath for larger images.",
        },
        localPath: {
          type: "string",
          minLength: 1,
          maxLength: 4096,
          description:
            "Local image file path on the same machine. Preferred for larger images; never fetched over HTTP.",
        },
      },
      anyOf: [{ required: ["dataBase64"] }, { required: ["localPath"] }],
    },
    inboundMessageResult: {
      type: "object",
      additionalProperties: false,
      required: ["ok"],
      properties: {
        ok: { const: true },
        duplicate: { type: "boolean" },
      },
    },
    statusParams: {
      type: "object",
      additionalProperties: false,
      required: ["status"],
      properties: {
        status: { enum: ["connecting", "connected", "reconnecting", "error", "disconnected"] },
        message: { type: "string", maxLength: 1000 },
      },
    },
    logParams: {
      type: "object",
      additionalProperties: false,
      required: ["level", "message"],
      properties: {
        level: { enum: ["debug", "info", "warn", "error"] },
        message: { type: "string", minLength: 1, maxLength: 2000 },
        data: { type: "object" },
      },
    },
    turnStartedParams: {
      type: "object",
      additionalProperties: false,
      required: ["turnId", "taskId"],
      properties: {
        turnId: { type: "string", minLength: 1, maxLength: 256 },
        taskId: { type: "string", minLength: 1, maxLength: 256 },
        conversationId: { type: "string", minLength: 1, maxLength: 256 },
        userId: { type: "string", minLength: 1, maxLength: 256 },
      },
    },
  },
};

const exampleManifest = {
  id: "internal-chat",
  name: "内部聊天",
  description: "连接公司内部聊天工具的本地渠道适配器",
  version: "0.1.0",
  apiVersion: CHAT_CHANNEL_PLUGIN_API_VERSION,
  capabilities: ["text", "image"],
  command: ["node", "adapter.js"],
  config: [
    {
      key: "baseUrl",
      label: "内部服务地址",
      type: "string",
      required: true,
      default: "http://127.0.0.1:17890",
      placeholder: "http://127.0.0.1:17890",
      pattern: "^https?://",
      description: "适配器访问内部聊天工具的地址。",
    },
    {
      key: "target",
      label: "指定联系人/群",
      type: "string",
      required: true,
      description: "适配器监听和回复的目标会话标识或名称。",
    },
    {
      key: "token",
      label: "访问令牌",
      type: "secret",
      required: true,
    },
    {
      key: "pollIntervalMs",
      label: "轮询间隔（毫秒）",
      type: "number",
      default: 1000,
      min: 200,
      max: 60000,
    },
    {
      key: "targetType",
      label: "目标类型",
      type: "select",
      default: "private",
      options: [
        { value: "private", label: "联系人" },
        { value: "group", label: "群" },
      ],
    },
  ],
};

const protocolReadme = `# ZCode Local 聊天渠道插件适配协议 v1

ZCode 启动插件目录里 channel.json 的 command，工作目录固定为插件目录，不经过 shell。
双方通过 stdin/stdout 交换 UTF-8 NDJSON（每行一个 JSON-RPC 2.0 对象）。
stderr 只用于诊断日志，stdout 只能输出协议帧。单帧上限 4 MiB。
请求可以双向发起；处理对方请求时不能阻塞读取 stdin，因为宿主在处理 inbound.message 期间可能反向调用 outbound.send。

## 方法

Host -> Adapter:
- initialize(params, 10s timeout): apiVersion, pluginId, connectionId, config, secrets, dataPath, locale, providerUserId?, displayName?, binding?. binding 为 { conversationId, chatType: private|group, chatId }，当前宿主按单会话绑定发送 private 且 chatId === conversationId。
- test(params {}, 15s timeout): result { ok, message? }.
- outbound.send(params, 30s timeout): messageId, conversationId, userId, text, replyToMessageId?.
  超长文本由适配器按聊天工具限制拆分。相同 messageId 必须幂等。
  宿主对 result.ok=false 且 error.retryable=true、JSON-RPC error data.retryable=true、超时或传输错误最多重试 3 次（0/500/1500ms）。
- turn_started(notification, best-effort): { turnId, taskId, conversationId?, userId? }。任务真正开始执行时发送，适配器可据此取消本地等待提示定时器；不要求响应。
- shutdown(params {}, 2s timeout): 宿主随后终止进程。

Adapter -> Host:
- inbound.message(params): messageId, userId, conversationId, text, attachments?, displayName?, createdAt?, replyToMessageId?.
  text 与 attachments 至少有一项非空。
  attachments 最多 4 个图片附件：{ id, kind: "image", filename, mimeType, sizeBytes?, dataBase64? | localPath? }。
  图片只能通过 dataBase64（单帧 4 MiB 内）或同机 localPath 提供，不支持 downloadUrl，宿主不会发起网络下载。
  声明 image 能力需要在 channel.json 的 capabilities 中包含 "image"。
  宿主返回 { ok: true, duplicate? } 后才能推进游标/删除待发队列。
  宿主失败返回 JSON-RPC error（-32000；参数非法 -32602 / 未知方法 -32601），data 为 { kind, retryable, selfHeal, detail? }。
  kind 为 host_runtime_gone | host_busy | config_invalid | provider_failed | plugin_protocol。
  retryable=true 当且仅当同一条消息稍后重投可能成功；不可恢复错误必须推进游标，不要无限重投。
  selfHeal 为 null | restart_process | wait；host_runtime_gone 时 retryable=false 且 selfHeal="restart_process"。
- status(notification): { status: connecting|connected|reconnecting|error|disconnected, message? }.
  适配器负责自身重连，重连中发 reconnecting，不要退出进程。
- log(notification): { level: debug|info|warn|error, message, data? }。宿主按原级别和 [plugin:<id>] 前缀转发到宿主日志；禁止记录密钥和消息正文。

未知通知忽略；未知请求方法返回 -32601；参数非法返回 -32602。
进程退出或 initialize 失败时宿主按 1s/2s/4s... 最长 30s 退避重启（仅启用的接入）。
`;

function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

async function createZipBase64(files: readonly ChatChannelSchemaBundleFile[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const zip = new ZipFile();
    for (const file of files) {
      zip.addBuffer(Buffer.from(file.content, "utf8"), file.name);
    }
    zip.end();
    const chunks: Buffer[] = [];
    const output = new PassThrough();
    output.on("data", (chunk: Buffer) => chunks.push(chunk));
    output.on("end", () => resolve(Buffer.concat(chunks).toString("base64")));
    output.on("error", reject);
    zip.outputStream.pipe(output);
  });
}

export async function buildChatChannelSchemaBundle(): Promise<ChatChannelSchemaBundle> {
  const files: ChatChannelSchemaBundleFile[] = [
    { name: "manifest.schema.json", content: jsonText(manifestSchema) },
    { name: "protocol.schema.json", content: jsonText(protocolSchema) },
    { name: "README.md", content: protocolReadme },
    { name: "examples/channel.json", content: jsonText(exampleManifest) },
  ];
  const zipBase64 = await createZipBase64(files);
  return {
    version: CHAT_CHANNEL_PLUGIN_API_VERSION,
    fileName: `zcode-chat-channel-schema-v${CHAT_CHANNEL_PLUGIN_API_VERSION}.zip`,
    files,
    zipBase64,
  };
}
