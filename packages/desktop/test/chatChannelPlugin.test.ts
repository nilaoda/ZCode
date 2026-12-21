import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  chatChannelInboundMessageParamsSchema,
  type BotConfig,
  type BotProviderCallbackResult,
} from "@zcode/shared";
import { setDataBaseDir } from "../../services/src/paths.js";
import { scanChatChannelPlugins } from "../../services/src/bots/channelPlugins/manifest.js";
import { createBotChannelPluginRuntime } from "../../services/src/bots/channelPlugins/runtime.js";
import { buildChatChannelSchemaBundle } from "../../services/src/bots/channelPlugins/schemaBundle.js";
import { createBotsService } from "../../services/src/bots/botsService.js";
import { BotsRepo } from "../../services/src/bots/repo.js";
import { createPluginBotProvider } from "../../services/src/bots/providers/pluginProvider.js";

const temporaryDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "zcode-chat-channel-"));
  temporaryDirs.push(dir);
  return dir;
}

afterEach(async () => {
  setDataBaseDir(null);
  for (const dir of temporaryDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

const mockAdapterSource = `
const readline = require("node:readline");
const fs = require("node:fs");
const path = require("node:path");

let dataPath = "";
let nextId = 100;
let conversationId = "";
let outboundLog = "";

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\\n");
}

function respond(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    dataPath = message.params.dataPath;
    outboundLog = path.join(dataPath, "outbound.log");
    respond(message.id, { ok: true });
    send({ jsonrpc: "2.0", method: "status", params: { status: "connected", message: "mock ready" } });
    send({
      jsonrpc: "2.0",
      id: nextId++,
      method: "inbound.message",
      params: {
        messageId: "m-1",
        userId: "user-1",
        conversationId: "conv-1",
        displayName: "Tester",
        text: "hello",
        attachments: [
          {
            id: "img-1",
            kind: "image",
            filename: "cat.png",
            mimeType: "image/png",
            localPath: "/tmp/cat.png",
          },
        ],
      },
    });
    return;
  }
  if (message.method === "test") {
    respond(message.id, { ok: true, message: "mock test ok" });
    return;
  }
  if (message.method === "outbound.send") {
    conversationId = message.params.conversationId;
    fs.appendFileSync(outboundLog, JSON.stringify(message.params) + "\\n");
    respond(message.id, { ok: true });
    return;
  }
  if (message.method === "shutdown") {
    respond(message.id, { ok: true });
    setTimeout(() => process.exit(0), 10);
  }
});
`;

function createBot(): BotConfig {
  return {
    id: "bot-test",
    name: "Test",
    provider: "plugin",
    enabled: true,
    pluginId: "mock-chat",
    pluginConfig: {},
    providerUserId: "user-1",
    allowedWorkspaces: ["*"],
    allowedCommands: {
      status: true,
      new: true,
      workspace: true,
      model: true,
      mode: true,
      thoughtLevel: true,
      reply: true,
    },
    currentOptions: {},
    replyMode: "assistant_changes",
  };
}

describe("chat channel plugin runtime", () => {
  it("scans valid, invalid and incompatible plugins", async () => {
    const base = await createTempDir();
    setDataBaseDir(base);
    const pluginsDir = join(base, ".zcode", "chat-channels");
    await mkdir(join(pluginsDir, "valid"), { recursive: true });
    await writeFile(
      join(pluginsDir, "valid", "channel.json"),
      JSON.stringify({
        id: "valid",
        name: "Valid",
        version: "0.1.0",
        apiVersion: 1,
        command: ["node", "adapter.js"],
      }),
    );
    await mkdir(join(pluginsDir, "old"), { recursive: true });
    await writeFile(
      join(pluginsDir, "old", "channel.json"),
      JSON.stringify({
        id: "old",
        name: "Old",
        version: "0.1.0",
        apiVersion: 0,
        command: ["node", "adapter.js"],
      }),
    );
    await mkdir(join(pluginsDir, "broken"), { recursive: true });
    await writeFile(join(pluginsDir, "broken", "channel.json"), "{");

    const result = await scanChatChannelPlugins();
    const byId = new Map(result.plugins.map((plugin) => [plugin.id, plugin]));
    expect(byId.get("valid")?.status).toBe("ok");
    expect(byId.get("old")?.status).toBe("incompatible");
    expect(byId.get("broken")?.status).toBe("invalid");
  });

  it("runs a stdio adapter for test, inbound, outbound and shutdown", async () => {
    const base = await createTempDir();
    setDataBaseDir(base);
    const pluginDir = join(base, ".zcode", "chat-channels", "mock-chat");
    await mkdir(pluginDir, { recursive: true });
    await writeFile(
      join(pluginDir, "channel.json"),
      JSON.stringify({
        id: "mock-chat",
        name: "Mock Chat",
        version: "1.0.0",
        apiVersion: 1,
        command: ["node", "adapter.cjs"],
      }),
    );
    await writeFile(join(pluginDir, "adapter.cjs"), mockAdapterSource);

    const bot = createBot();
    const callbacks: Array<{ provider: string; payload: unknown }> = [];
    const statuses: string[] = [];
    const runtime = createBotChannelPluginRuntime({
      credentialService: { load: async () => null },
      readConfig: async () => ({ version: 3, bots: [bot] }),
      processProviderCallback: async (provider, payload): Promise<BotProviderCallbackResult> => {
        callbacks.push({ provider, payload });
        return { ok: true, replies: [] };
      },
      statusSink: {
        getRuntimeStatus: () => undefined,
        setRuntimeStatus: (status) => statuses.push(status.status),
      },
      logger: { debug: () => {}, info: () => {}, warn: () => {} },
      runBackgroundTasks: false,
    });
    try {
      const testResult = await runtime.testDraft({ pluginId: "mock-chat" });
      expect(testResult).toEqual({ ok: true, message: "mock test ok" });

      await runtime.refresh();
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        if (callbacks.length > 0 && statuses.includes("connected")) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(statuses).toContain("connected");
      expect(callbacks).toHaveLength(1);
      expect(callbacks[0]?.provider).toBe("plugin");
      expect(callbacks[0]?.payload).toMatchObject({
        botId: "bot-test",
        message: {
          messageId: "m-1",
          userId: "user-1",
          conversationId: "conv-1",
          text: "hello",
          attachments: [
            expect.objectContaining({
              id: "img-1",
              kind: "image",
              filename: "cat.png",
              localPath: "/tmp/cat.png",
            }),
          ],
        },
      });

      await runtime.send(bot, {
        botId: bot.id,
        provider: "plugin",
        providerUserId: "conv-1",
        text: "reply text",
      });
      const logPath = join(base, ".zcode", "chat-channels-data", "bot-test", "outbound.log");
      const logged = (await readFile(logPath, "utf8")).trim().split("\n");
      expect(logged).toHaveLength(1);
      expect(JSON.parse(logged[0]!)).toMatchObject({
        conversationId: "conv-1",
        userId: "user-1",
        text: "reply text",
      });
    } finally {
      await runtime.dispose();
    }
  });

  it("accepts inbound image attachments without URL fetching", () => {
    const base = { messageId: "m-1", userId: "u-1", conversationId: "c-1" };
    const localImage = {
      id: "img-1",
      kind: "image" as const,
      filename: "a.png",
      mimeType: "image/png",
      localPath: "/tmp/a.png",
    };
    const inlineImage = {
      id: "img-2",
      kind: "image" as const,
      filename: "b.jpg",
      mimeType: "image/jpeg",
      dataBase64: "aGVsbG8=",
    };
    expect(
      chatChannelInboundMessageParamsSchema.safeParse({
        ...base,
        text: "",
        attachments: [localImage],
      }).success,
    ).toBe(true);
    expect(
      chatChannelInboundMessageParamsSchema.safeParse({
        ...base,
        text: "看图",
        attachments: [inlineImage],
      }).success,
    ).toBe(true);
    expect(
      chatChannelInboundMessageParamsSchema.safeParse({
        ...base,
        text: "",
        attachments: [{ ...localImage, downloadUrl: "https://example.com/a.png" }],
      }).success,
    ).toBe(false);
    expect(
      chatChannelInboundMessageParamsSchema.safeParse({
        ...base,
        text: "",
        attachments: [{ ...localImage, kind: "file", mimeType: "text/plain" }],
      }).success,
    ).toBe(false);
    expect(chatChannelInboundMessageParamsSchema.safeParse({ ...base, text: " " }).success).toBe(
      false,
    );

    const provider = createPluginBotProvider({ runtime: {} as never });
    const parsed = provider.parseCallback({
      botId: "bot-1",
      message: { ...base, text: "", attachments: [localImage] },
    });
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.text).toBe("");
    expect(parsed[0]?.attachments).toEqual([
      {
        id: "img-1",
        kind: "image",
        filename: "a.png",
        mimeType: "image/png",
        localPath: "/tmp/a.png",
      },
    ]);
  });

  it("bundles manifest and protocol schema zip", async () => {
    const bundle = await buildChatChannelSchemaBundle();
    expect(bundle.fileName).toBe("zcode-chat-channel-schema-v1.zip");
    expect(bundle.files.map((file) => file.name)).toEqual([
      "manifest.schema.json",
      "protocol.schema.json",
      "README.md",
      "examples/channel.json",
    ]);
    expect(Buffer.from(bundle.zipBase64, "base64").subarray(0, 2).toString()).toBe("PK");
    const manifestSchema = JSON.parse(
      bundle.files.find((file) => file.name === "manifest.schema.json")!.content,
    ) as { required?: string[] };
    expect(manifestSchema.required).toContain("apiVersion");
  });
});

const bindAdapterSource = `
const readline = require("node:readline");
const fs = require("node:fs");
const path = require("node:path");

let dataPath = "";
let nextId = 100;
let commandSent = false;

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\\n");
}

function respond(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    dataPath = message.params.dataPath;
    respond(message.id, { ok: true });
    send({ jsonrpc: "2.0", method: "status", params: { status: "connected" } });
    const timer = setInterval(() => {
      const file = path.join(dataPath, "command.txt");
      if (commandSent || !fs.existsSync(file)) return;
      commandSent = true;
      clearInterval(timer);
      const text = fs.readFileSync(file, "utf8");
      send({
        jsonrpc: "2.0",
        id: nextId++,
        method: "inbound.message",
        params: {
          messageId: "bind-message-1",
          userId: "user-42",
          conversationId: "conv-9",
          text,
        },
      });
    }, 30);
    return;
  }
  if (message.method === "outbound.send") {
    fs.appendFileSync(path.join(dataPath, "outbound.log"), JSON.stringify(message.params) + "\\n");
    respond(message.id, { ok: true });
    return;
  }
  if (message.method === "test") {
    respond(message.id, { ok: true, message: "ok" });
    return;
  }
  if (message.method === "shutdown") {
    respond(message.id, { ok: true });
    setTimeout(() => process.exit(0), 10);
  }
});
`;

describe("chat access service plugin channel", () => {
  it("binds a user through a mock adapter using real BotsService", async () => {
    const base = await createTempDir();
    setDataBaseDir(base);
    const pluginDir = join(base, ".zcode", "chat-channels", "mock-bind");
    await mkdir(pluginDir, { recursive: true });
    await writeFile(
      join(pluginDir, "channel.json"),
      JSON.stringify({
        id: "mock-bind",
        name: "Mock Bind",
        version: "1.0.0",
        apiVersion: 1,
        command: ["node", "adapter.cjs"],
      }),
    );
    await writeFile(join(pluginDir, "adapter.cjs"), bindAdapterSource);
    const service = createBotsService({
      repo: new BotsRepo(),
      credentialService: {
        load: async () => null,
        save: async () => undefined,
        delete: async () => undefined,
      },
      zcodeTaskService: {},
      projectService: {},
      remoteProjectService: undefined,
      broadcastService: undefined,
      settingService: { get: async () => ({ locale: "zh-CN" }) },
      modelSelectionService: { getView: async () => ({}) },
      runStartupBackgroundTasks: false,
    } as Parameters<typeof createBotsService>[0]);
    try {
      const bot = await service.saveBot({
        bot: {
          id: "bot-bind",
          name: "Bind Test",
          provider: "plugin",
          enabled: true,
          pluginId: "mock-bind",
          pluginConfig: {},
          allowedWorkspaces: ["*"],
          allowedCommands: {
            status: true,
            new: true,
            workspace: true,
            model: true,
            mode: true,
            thoughtLevel: true,
            reply: true,
          },
          currentOptions: {},
          replyMode: "assistant_changes",
        },
      });
      expect(bot.id).toBe("bot-bind");
      const { code } = await service.createBindCode({ botId: bot.id });
      const dataDir = join(base, ".zcode", "chat-channels-data", bot.id);
      await mkdir(dataDir, { recursive: true });
      await writeFile(join(dataDir, "command.txt"), `/bind ${code}`);
      const logPath = join(base, ".zcode", "chat-channels-data", bot.id, "outbound.log");
      const deadline = Date.now() + 10_000;
      let logged = "";
      while (Date.now() < deadline) {
        try {
          logged = await readFile(logPath, "utf8");
          if (logged.trim()) break;
        } catch {
          // wait for adapter to write the reply
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(logged).toContain("conv-9");
      expect(logged).toContain("绑定成功");
      const config = await service.getConfig();
      expect(config.bots.find((item) => item.id === bot.id)?.providerUserId).toBe("user-42");
    } finally {
      await service.disposeAllAndWait();
    }
  });
});
