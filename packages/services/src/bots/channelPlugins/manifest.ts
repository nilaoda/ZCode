import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  CHAT_CHANNEL_PLUGIN_API_VERSION,
  chatChannelPluginManifestSchema,
  type ChatChannelPluginConfigField,
  type ChatChannelPluginConfigValue,
  type ChatChannelPluginDescriptor,
  type ChatChannelPluginListResult,
  type ChatChannelPluginManifest,
} from "@zcode/shared";
import { getZCodeDataRootDir } from "#src/paths.js";

export const CHAT_CHANNEL_PLUGINS_DIRNAME = "chat-channels";
export const CHAT_CHANNEL_DATA_DIRNAME = "chat-channels-data";
const MANIFEST_FILENAME = "channel.json";
const MAX_MANIFEST_BYTES = 256 * 1024;

export function getChatChannelPluginsDir(): string {
  return join(getZCodeDataRootDir(), CHAT_CHANNEL_PLUGINS_DIRNAME);
}

export function getChatChannelDataDir(connectionId: string): string {
  return join(getZCodeDataRootDir(), CHAT_CHANNEL_DATA_DIRNAME, connectionId);
}

export async function ensureChatChannelPluginsDir(): Promise<string> {
  const directory = getChatChannelPluginsDir();
  await mkdir(directory, { recursive: true });
  return directory;
}

export async function ensureChatChannelDataDir(connectionId: string): Promise<string> {
  const directory = getChatChannelDataDir(connectionId);
  await mkdir(directory, { recursive: true });
  return directory;
}

function formatZodError(error: unknown): string {
  if (error && typeof error === "object" && "issues" in error) {
    const issues = (error as { issues?: Array<{ path?: PropertyKey[]; message?: string }> }).issues;
    if (Array.isArray(issues) && issues.length > 0) {
      return issues
        .map((issue) => {
          const path = (issue.path ?? []).map((part) => String(part)).join(".");
          return path ? `${path}: ${issue.message ?? "invalid"}` : (issue.message ?? "invalid");
        })
        .join("; ");
    }
  }
  return error instanceof Error ? error.message : String(error);
}

interface LoadedChannelPlugin {
  descriptor: ChatChannelPluginDescriptor;
  manifest?: ChatChannelPluginManifest;
}

function baseDescriptor(params: {
  id: string;
  name: string;
  manifestPath: string;
  pluginDir: string;
  status: ChatChannelPluginDescriptor["status"];
  error?: string;
}): ChatChannelPluginDescriptor {
  return {
    id: params.id,
    name: params.name,
    capabilities: ["text"],
    pluginDir: params.pluginDir,
    manifestPath: params.manifestPath,
    status: params.status,
    ...(params.error ? { error: params.error } : {}),
    config: [],
  };
}

async function loadChannelPlugin(
  pluginDir: string,
  fallbackId: string,
): Promise<LoadedChannelPlugin> {
  const manifestPath = join(pluginDir, MANIFEST_FILENAME);
  const invalid = (error: string): LoadedChannelPlugin => ({
    descriptor: baseDescriptor({
      id: fallbackId,
      name: fallbackId,
      manifestPath,
      pluginDir,
      status: "invalid",
      error,
    }),
  });
  try {
    const info = await stat(manifestPath);
    if (!info.isFile()) {
      return invalid(`${MANIFEST_FILENAME} 不是普通文件`);
    }
    if (info.size > MAX_MANIFEST_BYTES) {
      return invalid(`${MANIFEST_FILENAME} 超过 ${MAX_MANIFEST_BYTES} 字节上限`);
    }
  } catch {
    return invalid(`缺少 ${MANIFEST_FILENAME}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(manifestPath, "utf8")) as unknown;
  } catch (error) {
    return invalid(`无法解析 ${MANIFEST_FILENAME}: ${formatZodError(error)}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return invalid(`${MANIFEST_FILENAME} 必须是 JSON 对象`);
  }
  const record = raw as Record<string, unknown>;
  const rawId = typeof record.id === "string" && record.id.trim() ? record.id.trim() : fallbackId;
  const rawName =
    typeof record.name === "string" && record.name.trim() ? record.name.trim() : rawId;
  const rawVersion = typeof record.version === "string" ? record.version : undefined;
  if (record.apiVersion !== CHAT_CHANNEL_PLUGIN_API_VERSION) {
    const apiVersion = typeof record.apiVersion === "number" ? record.apiVersion : undefined;
    return {
      descriptor: {
        ...baseDescriptor({
          id: rawId,
          name: rawName,
          manifestPath,
          pluginDir,
          status: "incompatible",
          error: `协议版本不兼容：需要 apiVersion ${CHAT_CHANNEL_PLUGIN_API_VERSION}，实际为 ${String(record.apiVersion)}`,
        }),
        ...(rawVersion ? { version: rawVersion } : {}),
        ...(apiVersion !== undefined ? { apiVersion } : {}),
      },
    };
  }
  const parsed = chatChannelPluginManifestSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      descriptor: {
        ...baseDescriptor({
          id: rawId,
          name: rawName,
          manifestPath,
          pluginDir,
          status: "invalid",
          error: formatZodError(parsed.error),
        }),
        ...(rawVersion ? { version: rawVersion } : {}),
        ...(typeof record.apiVersion === "number" ? { apiVersion: record.apiVersion } : {}),
      },
    };
  }
  const manifest = parsed.data;
  return {
    descriptor: {
      id: manifest.id,
      name: manifest.name,
      ...(manifest.description ? { description: manifest.description } : {}),
      version: manifest.version,
      apiVersion: manifest.apiVersion,
      capabilities: manifest.capabilities ?? ["text"],
      pluginDir,
      manifestPath,
      status: "ok",
      config: manifest.config ?? [],
      command: manifest.command,
    },
    manifest,
  };
}

export async function scanChatChannelPlugins(): Promise<ChatChannelPluginListResult> {
  const directory = await ensureChatChannelPluginsDir();
  let entries: Array<{ name: string; isDirectory(): boolean }>;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return { directory, plugins: [] };
  }
  const plugins: ChatChannelPluginDescriptor[] = [];
  const seenIds = new Map<string, string>();
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const loaded = await loadChannelPlugin(join(directory, entry.name), entry.name);
    const existing = seenIds.get(loaded.descriptor.id);
    if (existing) {
      loaded.descriptor = {
        ...loaded.descriptor,
        status: "invalid",
        error: `插件 id "${loaded.descriptor.id}" 与目录 ${existing} 重复`,
      };
    } else {
      seenIds.set(loaded.descriptor.id, entry.name);
    }
    plugins.push(loaded.descriptor);
  }
  plugins.sort(
    (left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
  );
  return { directory, plugins };
}

export async function findChatChannelPlugin(
  pluginId: string,
): Promise<{
  descriptor: ChatChannelPluginDescriptor;
  manifest?: ChatChannelPluginManifest;
} | null> {
  const result = await scanChatChannelPlugins();
  const descriptor = result.plugins.find((plugin) => plugin.id === pluginId);
  if (!descriptor) return null;
  if (descriptor.status !== "ok") {
    return { descriptor };
  }
  const loaded = await loadChannelPlugin(descriptor.pluginDir, descriptor.id);
  return { descriptor: loaded.descriptor, manifest: loaded.manifest };
}

function readFieldDefault(
  field: ChatChannelPluginConfigField,
): ChatChannelPluginConfigValue | undefined {
  return field.default;
}

export interface ValidatedChatChannelPluginConfig {
  config: Record<string, ChatChannelPluginConfigValue>;
  secrets: Record<string, string>;
}

/**
 * 校验接入配置与密钥（secret 合并后检查 required），并补齐默认值。
 * configValues 只包含非 secret 字段；secrets 只包含 secret 字段。
 */
export function validateChatChannelPluginConfig(
  manifest: ChatChannelPluginManifest,
  rawConfig: Record<string, ChatChannelPluginConfigValue> | undefined,
  rawSecrets: Record<string, string> | undefined,
): ValidatedChatChannelPluginConfig {
  const fields = manifest.config ?? [];
  const config: Record<string, ChatChannelPluginConfigValue> = {};
  const secrets: Record<string, string> = {};
  for (const field of fields) {
    if (field.type === "secret") {
      const value = rawSecrets?.[field.key];
      if (typeof value === "string" && value.trim()) {
        secrets[field.key] = value;
      } else if (field.required) {
        throw new Error(`缺少必填密钥字段：${field.label} (${field.key})`);
      }
      continue;
    }
    const rawValue = rawConfig?.[field.key];
    const value = rawValue === undefined ? readFieldDefault(field) : rawValue;
    if (value === undefined) {
      if (field.required) {
        throw new Error(`缺少必填配置项：${field.label} (${field.key})`);
      }
      continue;
    }
    switch (field.type) {
      case "string": {
        if (typeof value !== "string") {
          throw new Error(`配置项 ${field.label} 必须是字符串`);
        }
        if (field.pattern && !new RegExp(field.pattern, "u").test(value)) {
          throw new Error(`配置项 ${field.label} 不符合格式要求：${field.pattern}`);
        }
        config[field.key] = value;
        break;
      }
      case "number": {
        if (typeof value !== "number" || !Number.isFinite(value)) {
          throw new Error(`配置项 ${field.label} 必须是数字`);
        }
        if (field.min !== undefined && value < field.min) {
          throw new Error(`配置项 ${field.label} 不能小于 ${field.min}`);
        }
        if (field.max !== undefined && value > field.max) {
          throw new Error(`配置项 ${field.label} 不能大于 ${field.max}`);
        }
        config[field.key] = value;
        break;
      }
      case "boolean": {
        if (typeof value !== "boolean") {
          throw new Error(`配置项 ${field.label} 必须是布尔值`);
        }
        config[field.key] = value;
        break;
      }
      case "select": {
        if (typeof value !== "string") {
          throw new Error(`配置项 ${field.label} 必须是字符串选项`);
        }
        if (!field.options?.some((option) => option.value === value)) {
          throw new Error(`配置项 ${field.label} 不在可选项范围内`);
        }
        config[field.key] = value;
        break;
      }
    }
  }
  return { config, secrets };
}

export function buildChatChannelPluginBotName(
  descriptor: ChatChannelPluginDescriptor,
  existingName: string | undefined,
): string {
  const trimmed = existingName?.trim();
  return trimmed || descriptor.name;
}
