import { z } from "zod";

/** 渠道插件协议版本；manifest.apiVersion 必须与此一致。 */
export const CHAT_CHANNEL_PLUGIN_API_VERSION = 1 as const;

/** 渠道插件清单中 config 字段的值类型（secret 单独存 CredentialService）。 */
export const chatChannelPluginConfigValueSchema = z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
]);
export type ChatChannelPluginConfigValue = z.infer<typeof chatChannelPluginConfigValueSchema>;

const chatChannelPluginConfigOptionSchema = z
  .object({
    value: z.string().min(1).max(200),
    label: z.string().trim().min(1).max(80),
  })
  .strict();

export const chatChannelPluginConfigFieldTypeSchema = z.enum([
  "string",
  "secret",
  "number",
  "boolean",
  "select",
]);
export type ChatChannelPluginConfigFieldType = z.infer<
  typeof chatChannelPluginConfigFieldTypeSchema
>;

export const chatChannelPluginConfigFieldSchema = z
  .object({
    key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/),
    label: z.string().trim().min(1).max(80),
    description: z.string().trim().max(200).optional(),
    type: chatChannelPluginConfigFieldTypeSchema,
    required: z.boolean().optional(),
    default: chatChannelPluginConfigValueSchema.optional(),
    placeholder: z.string().max(120).optional(),
    pattern: z.string().min(1).max(500).optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    options: z.array(chatChannelPluginConfigOptionSchema).min(1).max(50).optional(),
  })
  .strict()
  .superRefine((field, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: "custom", path, message });
    if (field.type === "select") {
      if (!field.options?.length) {
        issue(["options"], "select fields require at least one option");
      }
    } else if (field.options !== undefined) {
      issue(["options"], "options is only allowed for select fields");
    }
    if (field.type === "number") {
      if (field.pattern !== undefined)
        issue(["pattern"], "pattern is only allowed for string fields");
      if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
        issue(["min"], "min must be less than or equal to max");
      }
    } else {
      if (field.min !== undefined) issue(["min"], "min is only allowed for number fields");
      if (field.max !== undefined) issue(["max"], "max is only allowed for number fields");
    }
    if (field.type === "string" || field.type === "secret") {
      if (field.pattern !== undefined) {
        try {
          new RegExp(field.pattern, "u");
        } catch {
          issue(["pattern"], "pattern must be a valid regular expression");
        }
      }
    } else if (field.pattern !== undefined) {
      issue(["pattern"], "pattern is only allowed for string fields");
    }
    if (field.type === "secret" && field.default !== undefined) {
      issue(["default"], "secret fields cannot declare a default value");
    }
    if (field.default !== undefined) {
      const expectedType =
        field.type === "number"
          ? "number"
          : field.type === "boolean"
            ? "boolean"
            : field.type === "select" || field.type === "string"
              ? "string"
              : null;
      if (expectedType && typeof field.default !== expectedType) {
        issue(["default"], `default must be a ${expectedType}`);
      }
      if (field.type === "select" && typeof field.default === "string") {
        if (!field.options?.some((option) => option.value === field.default)) {
          issue(["default"], "default must match one of the select options");
        }
      }
      if (field.type === "number" && typeof field.default === "number") {
        if (field.min !== undefined && field.default < field.min) {
          issue(["default"], "default must be greater than or equal to min");
        }
        if (field.max !== undefined && field.default > field.max) {
          issue(["default"], "default must be less than or equal to max");
        }
      }
      if (field.type === "string" && typeof field.default === "string" && field.pattern) {
        try {
          if (!new RegExp(field.pattern, "u").test(field.default)) {
            issue(["default"], "default must match pattern");
          }
        } catch {
          // pattern 的非法正则已经单独报错。
        }
      }
    }
  });
export type ChatChannelPluginConfigField = z.infer<typeof chatChannelPluginConfigFieldSchema>;

export const chatChannelPluginManifestSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/),
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(500).optional(),
    version: z.string().regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/),
    apiVersion: z.literal(CHAT_CHANNEL_PLUGIN_API_VERSION),
    capabilities: z
      .array(z.enum(["text", "image"]))
      .min(1)
      .max(2)
      .optional(),
    command: z.array(z.string().min(1).max(1024)).min(1).max(32),
    config: z.array(chatChannelPluginConfigFieldSchema).max(32).optional(),
  })
  .strict()
  .superRefine((manifest, ctx) => {
    const capabilities = new Set<string>();
    manifest.capabilities?.forEach((capability, index) => {
      if (capabilities.has(capability)) {
        ctx.addIssue({
          code: "custom",
          path: ["capabilities", index],
          message: `duplicate capability: ${capability}`,
        });
      }
      capabilities.add(capability);
    });
    const keys = new Set<string>();
    manifest.config?.forEach((field, index) => {
      if (keys.has(field.key)) {
        ctx.addIssue({
          code: "custom",
          path: ["config", index, "key"],
          message: `duplicate config key: ${field.key}`,
        });
      }
      keys.add(field.key);
    });
  });
export type ChatChannelPluginManifest = z.infer<typeof chatChannelPluginManifestSchema>;

export const chatChannelPluginCapabilities = ["text", "image"] as const;
export type ChatChannelPluginCapability = (typeof chatChannelPluginCapabilities)[number];

/** 单条入站消息最多携带的图片附件数，与 BotsService 的 4 个附件上限一致。 */
export const CHAT_CHANNEL_MAX_INBOUND_ATTACHMENTS = 4;
/** dataBase64 内联图片上限（字符数）；更大图片请使用 localPath，避免超过 4 MiB 协议帧。 */
export const CHAT_CHANNEL_MAX_INLINE_IMAGE_BASE64_CHARS = 3_000_000;

export type ChatChannelPluginStatus = "ok" | "invalid" | "incompatible";

export interface ChatChannelPluginDescriptor {
  id: string;
  name: string;
  description?: string;
  version?: string;
  apiVersion?: number;
  capabilities: string[];
  pluginDir: string;
  manifestPath: string;
  status: ChatChannelPluginStatus;
  error?: string;
  config: ChatChannelPluginConfigField[];
  command?: string[];
}

export interface ChatChannelPluginListResult {
  directory: string;
  plugins: ChatChannelPluginDescriptor[];
}

export interface ChatChannelSchemaBundleFile {
  name: string;
  content: string;
}

export interface ChatChannelSchemaBundle {
  version: number;
  fileName: string;
  files: ChatChannelSchemaBundleFile[];
  zipBase64: string;
}

export const chatChannelStatusSchema = z.enum([
  "connecting",
  "connected",
  "reconnecting",
  "error",
  "disconnected",
]);
export type ChatChannelStatus = z.infer<typeof chatChannelStatusSchema>;

export const chatChannelErrorKindSchema = z.enum([
  "host_runtime_gone",
  "host_busy",
  "config_invalid",
  "provider_failed",
  "plugin_protocol",
]);
export type ChatChannelErrorKind = z.infer<typeof chatChannelErrorKindSchema>;

export const chatChannelErrorSelfHealSchema = z
  .union([z.literal("restart_process"), z.literal("wait")])
  .nullable();
export type ChatChannelErrorSelfHeal = z.infer<typeof chatChannelErrorSelfHealSchema>;

export const chatChannelErrorDataSchema = z
  .object({
    kind: chatChannelErrorKindSchema,
    retryable: z.boolean(),
    selfHeal: chatChannelErrorSelfHealSchema,
    detail: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type ChatChannelErrorData = z.infer<typeof chatChannelErrorDataSchema>;

export const chatChannelInitializeBindingSchema = z
  .object({
    conversationId: z.string().trim().min(1).max(256),
    chatType: z.enum(["private", "group"]),
    chatId: z.string().trim().min(1).max(256),
  })
  .strict();
export type ChatChannelInitializeBinding = z.infer<typeof chatChannelInitializeBindingSchema>;

export const chatChannelInitializeParamsSchema = z
  .object({
    apiVersion: z.literal(CHAT_CHANNEL_PLUGIN_API_VERSION),
    pluginId: z.string().min(1).max(64),
    connectionId: z.string().min(1).max(128),
    config: z.record(z.string(), chatChannelPluginConfigValueSchema),
    secrets: z.record(z.string(), z.string()),
    dataPath: z.string().min(1),
    locale: z.string().min(1).max(32),
    providerUserId: z.string().trim().min(1).max(256).optional(),
    displayName: z.string().trim().min(1).max(128).optional(),
    binding: chatChannelInitializeBindingSchema.optional(),
  })
  .strict();
export type ChatChannelInitializeParams = z.infer<typeof chatChannelInitializeParamsSchema>;

export const chatChannelTestResultSchema = z
  .object({
    ok: z.boolean(),
    message: z.string().max(1000).optional(),
  })
  .strict();
export type ChatChannelTestResult = z.infer<typeof chatChannelTestResultSchema>;

export const chatChannelInboundAttachmentSchema = z
  .object({
    id: z.string().trim().min(1).max(128),
    kind: z.literal("image"),
    filename: z.string().trim().min(1).max(256),
    mimeType: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^image\//u, "mimeType must be image/*"),
    sizeBytes: z.number().int().nonnegative().optional(),
    dataBase64: z.string().min(1).max(CHAT_CHANNEL_MAX_INLINE_IMAGE_BASE64_CHARS).optional(),
    localPath: z.string().min(1).max(4096).optional(),
  })
  .strict()
  .superRefine((attachment, ctx) => {
    if (!attachment.dataBase64 && !attachment.localPath) {
      ctx.addIssue({
        code: "custom",
        message: "image attachment requires dataBase64 or localPath",
      });
    }
  });
export type ChatChannelInboundAttachment = z.infer<typeof chatChannelInboundAttachmentSchema>;

export const chatChannelInboundMessageParamsSchema = z
  .object({
    messageId: z.string().trim().min(1).max(256),
    userId: z.string().trim().min(1).max(256),
    conversationId: z.string().trim().min(1).max(256),
    text: z.string().max(65536),
    attachments: z
      .array(chatChannelInboundAttachmentSchema)
      .max(CHAT_CHANNEL_MAX_INBOUND_ATTACHMENTS)
      .optional(),
    displayName: z.string().trim().min(1).max(128).optional(),
    createdAt: z.number().int().optional(),
    replyToMessageId: z.string().trim().min(1).max(256).optional(),
  })
  .strict()
  .superRefine((message, ctx) => {
    if (!message.text.trim() && !message.attachments?.length) {
      ctx.addIssue({
        code: "custom",
        path: ["text"],
        message: "text or attachments is required",
      });
    }
  });
export type ChatChannelInboundMessageParams = z.infer<typeof chatChannelInboundMessageParamsSchema>;

export const chatChannelInboundMessageResultSchema = z
  .object({
    ok: z.literal(true),
    duplicate: z.boolean().optional(),
  })
  .strict();
export type ChatChannelInboundMessageResult = z.infer<typeof chatChannelInboundMessageResultSchema>;

export const chatChannelOutboundSendParamsSchema = z
  .object({
    messageId: z.string().min(1).max(128),
    conversationId: z.string().min(1).max(256),
    userId: z.string().min(1).max(256),
    text: z.string().max(1048576),
    replyToMessageId: z.string().min(1).max(256).optional(),
  })
  .strict();
export type ChatChannelOutboundSendParams = z.infer<typeof chatChannelOutboundSendParamsSchema>;

export const chatChannelOutboundSendErrorSchema = z
  .object({
    code: z.string().min(1).max(64),
    message: z.string().min(1).max(1000),
    retryable: z.boolean(),
  })
  .strict();

export const chatChannelOutboundSendResultSchema = z.union([
  z.object({ ok: z.literal(true) }).strict(),
  z
    .object({
      ok: z.literal(false),
      error: chatChannelOutboundSendErrorSchema,
    })
    .strict(),
]);
export type ChatChannelOutboundSendResult = z.infer<typeof chatChannelOutboundSendResultSchema>;

export const chatChannelStatusNotificationSchema = z
  .object({
    status: chatChannelStatusSchema,
    message: z.string().max(1000).optional(),
  })
  .strict();
export type ChatChannelStatusNotification = z.infer<typeof chatChannelStatusNotificationSchema>;

export const chatChannelLogNotificationSchema = z
  .object({
    level: z.enum(["debug", "info", "warn", "error"]),
    message: z.string().min(1).max(2000),
    data: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type ChatChannelLogNotification = z.infer<typeof chatChannelLogNotificationSchema>;

export const chatChannelTurnStartedNotificationSchema = z
  .object({
    turnId: z.string().trim().min(1).max(256),
    taskId: z.string().trim().min(1).max(256),
    conversationId: z.string().trim().min(1).max(256).optional(),
    userId: z.string().trim().min(1).max(256).optional(),
  })
  .strict();
export type ChatChannelTurnStartedNotification = z.infer<
  typeof chatChannelTurnStartedNotificationSchema
>;
