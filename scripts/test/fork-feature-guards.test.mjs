import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "../..");

async function read(relativePath) {
  return readFile(resolve(root, relativePath), "utf8");
}

// 上游整文件替换会静默丢掉 fork 独有改动。这些断言只钉住「功能还在」的
// 最小标记，不锁实现细节；确实要改功能时同步改断言即可。

test("fork: 思考中的实时速度保留最终实现（3s 刷新 + 切会话基线）", async () => {
  const source = await read("packages/ui/src/components/ai-elements/reasoning.tsx");
  for (const marker of [
    "LiveReasoningSpeed",
    "LIVE_SPEED_REFRESH_MS = 3000",
    "baselineTokens",
    "chat.reasoning.liveTokensPerSecond",
  ]) {
    assert.ok(source.includes(marker), `reasoning.tsx 缺少 ${marker}`);
  }
  for (const locale of ["zh-CN", "en-US", "ja-JP", "ko-KR", "ru-RU"]) {
    const messages = await read(`packages/ui/src/i18n/locales/${locale}.ts`);
    assert.ok(
      messages.includes("chat.reasoning.liveTokensPerSecond"),
      `${locale} 缺少实时速度文案`,
    );
  }
});

test("fork: 上下文生成速度窗口在投影 clone/adopt 与 hydration seed 中保留", async () => {
  const source = await read(
    "apps/zcode-cli/packages/bootstrap/src/zcode-protocol-v4/product-projection.ts",
  );
  for (const marker of [
    "decodeWindow: current.decodeWindow",
    "clone.decodeSamples = [...this.decodeSamples]",
    "this.decodeSamples = candidate.decodeSamples",
    "recordDecodeSample",
  ]) {
    assert.ok(source.includes(marker), `product-projection.ts 缺少 ${marker}`);
  }
});

test("fork: 不创建 OAuth provider adapter，且登录入口 fail-closed", async () => {
  const providers = await read("packages/services/src/oauth/providers/index.ts");
  assert.ok(providers.includes("外部登录服务已整体移除"));
  assert.ok(providers.includes("return [];"));
  const service = await read("packages/services/src/oauth/oauthService.ts");
  assert.ok(service.includes("Login is disabled in Local builds"));
});

test("fork: 反馈客户端保留 Local 出网闸门", async () => {
  const source = await read("packages/services/src/feedback/feedbackHttpClient.ts");
  assert.ok(source.includes("isProductEndpointDisabled()"));
  assert.ok(source.includes("Feedback is disabled in Local builds"));
});

test("fork: 设置页不出现无效的自动更新开关", async () => {
  const helpers = await read("packages/ui/src/settingsPageHelpers.tsx");
  assert.ok(!helpers.includes("settings.receivePreviewUpdates"));
  assert.ok(!helpers.includes("settings.autoDownloadAndInstallUpdates"));
  const searchIndex = await read("packages/ui/src/settings-search/settingsSearchIndex.ts");
  assert.ok(!searchIndex.includes("settings.receivePreviewUpdates"));
  assert.ok(!searchIndex.includes("settings.autoDownloadAndInstallUpdates"));
});

test("fork: Local 构建隐藏分享管理分区", async () => {
  const source = await read("packages/ui/src/lib/settingsNavigation.ts");
  assert.ok(source.includes('ZCODE_LOCAL_ONLY_BUILD && section === "shares"'));
});

test("fork: Web 构建与桌面共用 Local 档位", async () => {
  const viteConfig = await read("packages/web/vite.config.ts");
  assert.ok(viteConfig.includes("__ZCODE_PRODUCT_FLAVOR__"));
  const buildScript = await read("scripts/build-zcode.mjs");
  assert.ok(buildScript.includes('ZCODE_LOCAL_IDENTITY: "1"'));
});

test("fork: CLI 登录命令与 Web 远控登录路由在 Local 构建关闭", async () => {
  const cliBuild = await read("apps/zcode-cli/packages/cli/scripts/build.mjs");
  assert.ok(cliBuild.includes('__ZCODE_PRODUCT_FLAVOR__: JSON.stringify("local")'));
  for (const file of [
    "apps/zcode-cli/packages/cli/src/login-command.ts",
    "apps/zcode-cli/packages/cli/src/command-center/create.ts",
    "apps/zcode-cli/packages/bootstrap/src/auth-login.ts",
  ]) {
    assert.ok((await read(file)).includes("ZCODE_LOCAL_ONLY_BUILD"), `${file} 缺少 Local 登录门禁`);
  }
  const webMain = await read("packages/web/src/main.tsx");
  assert.ok(webMain.includes("ZCODE_LOCAL_ONLY_BUILD"));
  assert.ok(webMain.includes('window.location.replace("/")'));
});

test("fork: 数据根展示与视觉助手 Host 守卫保留", async () => {
  const settings = await read("packages/ui/src/SettingsPage.tsx");
  assert.ok(settings.includes("info.dataBaseDir ?? info.homedir"));
  const pluginManagement = await read("packages/services/src/plugins/pluginManagementService.ts");
  for (const marker of [
    "VISION_ASSISTANT_PLUGIN_ID",
    "listVisionModelCandidates",
    "changed.fire()",
    "disposeAll()",
  ]) {
    assert.ok(pluginManagement.includes(marker), `pluginManagementService 缺少 ${marker}`);
  }
});

test("fork: 视觉助手保持默认关闭", async () => {
  const definitions = await read(
    "apps/zcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts",
  );
  const visionBlock = definitions.match(/name: "vision-assistant"[\s\S]{0,500}/u)?.[0] ?? "";
  assert.ok(visionBlock.length > 0, "官方插件定义缺少 vision-assistant");
  assert.ok(!visionBlock.includes("defaultEnabled: true"), "视觉助手不应默认启用");
  const marketplaces = await read("packages/shared/src/plugin-marketplaces.ts");
  assert.ok(!marketplaces.includes("vision-assistant@zcode-plugins-official"));
});

test("fork: SEA 清单保持剔除云端插件与 CUA 运行时", async () => {
  const sea = await read("apps/zcode-cli/packages/cli/scripts/sea-official-plugin-assets.mjs");
  for (const name of ["image-search", "zcode-site", "computer-use"]) {
    assert.ok(!sea.includes(`name: "${name}"`), `${name} 不得随发行版分发`);
  }
  assert.ok(sea.includes('name: "vision-assistant"'), "视觉助手必须随发行版分发");
});

test("fork: 预装工具优先使用包内归档，Local 构建不出网", async () => {
  const installation = await read("packages/desktop/src/preinstalled-tools/installation.ts");
  for (const marker of [
    "findBundledArchive",
    "verifyBundledArchive",
    "ZCODE_LOCAL_ONLY_BUILD",
    "包内未提供预装工具归档",
  ]) {
    assert.ok(installation.includes(marker), `installation.ts 缺少 ${marker}`);
  }

  const builder = await read("packages/desktop/electron-builder.config.js");
  assert.ok(
    builder.includes("bundled-tools/${targetPlatform.key}/preinstalled-tools"),
    "electron-builder 必须把当前平台的预装归档打进安装包",
  );

  const bundle = await read("packages/desktop/scripts/bundle.mjs");
  assert.ok(
    bundle.includes("prepare:preinstalled-tool-archives"),
    "bundle.mjs 必须在打包前暂存预装归档",
  );
});

test("fork: 逐图识图模型选择保留在 composer 附件链路", async () => {
  const attachments = await read("packages/ui/src/v4/composer/useComposerAttachments.ts");
  for (const marker of [
    "setVisionModel",
    "visionModel: attachmentRef.visionModel",
    "visionModel: item.visionModel",
  ]) {
    assert.ok(attachments.includes(marker), `useComposerAttachments 缺少 ${marker}`);
  }
  const composer = await read("packages/ui/src/v4/ConversationComposer.tsx");
  for (const marker of ["ImageVisionModelSelect", "attachmentsApi.setVisionModel"]) {
    assert.ok(composer.includes(marker), `ConversationComposer 缺少 ${marker}`);
  }
  assert.ok(
    (await read("packages/ui/src/v4/composer/ImageVisionModelSelect.tsx")).includes(
      "vision.thisImage",
    ),
    "ImageVisionModelSelect 必须保留逐图文案",
  );
});

test("fork: 数据根隔离补丁保留（设置/记忆/迁移/导出日志）", async () => {
  const settingService = await read("packages/services/src/setting/settingService.ts");
  assert.ok(settingService.includes("resolveZCodeUserRootDir()"));
  const memoryService = await read("packages/services/src/memory/memoryService.ts");
  assert.ok(
    memoryService.includes('join(getZCodeDataRootDir(), "cli", "memories", "projects")'),
    "项目记忆根必须跟随数据根",
  );
  const paths = await read("packages/services/src/paths.ts");
  assert.ok(
    paths.includes("copyProjectMemoryStorage(oldCli, newCli)"),
    "数据目录迁移必须复制项目记忆",
  );
  const exportLogs = await read("packages/desktop/src/main/exportLogs.ts");
  assert.ok(exportLogs.includes("resolveZCodeUserRootDir()"));
  const fileConfig = await read(
    "apps/zcode-cli/packages/adapters/src/config/file-config.adapter.ts",
  );
  assert.ok(
    fileConfig.includes("resolveZCodeUserRootDir") &&
      fileConfig.includes("ZCODE_DATA_BASE_DIR_ENV"),
    "CLI 用户配置路径必须跟随数据根",
  );
});

test("fork: 供应商模板与 Gen UI 白名单保持本地化", async () => {
  const picker = await read(
    "packages/ui/src/settings/model-provider-section/ProviderTemplatePicker.tsx",
  );
  assert.ok(picker.includes('id: "other"'));
  assert.ok(!picker.includes('id: "zhipu"'), "Local 不显示智谱预设分组");
  const genUi = await read("packages/shared/src/gen-ui/contract.ts");
  assert.ok(!genUi.includes('"zcode.z.ai"'), "Gen UI 白名单不得包含自有 CDN");
});

test("fork: 预装工具文案与 Windows zip 解压修复保留", async () => {
  const dialog = await read("packages/ui/src/preinstalled-tools/PreinstalledToolsDialog.tsx");
  assert.ok(dialog.includes("sizeInfo.bundled"));
  const extract = await read("scripts/prebuilt-binary-extract.mjs");
  assert.ok(extract.includes("System32"));
});

test("fork: 自动更新与外部站点入口在 Local 保持关闭", async () => {
  const main = await read("packages/desktop/src/main/index.ts");
  assert.ok(main.includes('ZCODE_PRODUCT_FLAVOR === "production" && ZCODE_AUTO_UPDATE_ENABLED'));
  const help = await read("packages/ui/src/WorkspaceHelpMenuButton.tsx");
  assert.ok(help.includes("ZCODE_LOCAL_ONLY_BUILD ? null : ("));
});

test("fork: 聊天接入只保留本地渠道插件，公网渠道实现不回归", async () => {
  const service = await read("packages/services/src/bots/botsService.ts");
  assert.ok(service.includes("plugin: createPluginBotProvider"));
  for (const endpoint of [
    "api.telegram.org",
    "open.feishu.cn",
    "open.larksuite.com",
    "ilinkai.weixin.qq.com",
  ]) {
    assert.ok(!service.includes(endpoint), `botsService 不应包含公网端点 ${endpoint}`);
  }
  const pluginProvider = await read("packages/services/src/bots/providers/pluginProvider.ts");
  assert.ok(pluginProvider.includes("createPluginBotProvider"));
  const settingsNav = await read("packages/ui/src/lib/settingsNavigation.ts");
  assert.ok(settingsNav.includes('"chatAccess"'), "设置导航缺少聊天接入分区");
  const settingsPage = await read("packages/ui/src/SettingsPage.tsx");
  assert.ok(settingsPage.includes("ChatAccessSection"));
  const chatAccess = await read("packages/ui/src/chat-access/ChatAccessSection.tsx");
  assert.ok(chatAccess.includes("botsService"));
  const schema = await read("packages/services/src/bots/channelPlugins/schemaBundle.ts");
  assert.ok(schema.includes("zcode-chat-channel-schema"));
  assert.ok(schema.includes("manifest.schema.json"));
  assert.ok(schema.includes("protocol.schema.json"));
  const zh = await read("packages/ui/src/i18n/locales/zh-CN.ts");
  assert.ok(zh.includes('"settings.chatAccess.title": "聊天接入"'));
  assert.ok(!zh.includes('"chatAccess.title": "机器人"'));
});

test("fork: 聊天接入源码不引入公网请求或公网 SDK", async () => {
  const botsRoot = "packages/services/src/bots";
  const files = (await readdir(resolve(root, botsRoot), { recursive: true }))
    .filter((file) => file.endsWith(".ts"))
    .sort();
  assert.ok(files.length > 10, "聊天接入源码目录不应为空");
  for (const file of files) {
    const source = await read(`${botsRoot}/${file}`);
    for (const endpoint of [
      "api.telegram.org",
      "open.feishu.cn",
      "open.larksuite.com",
      "ilinkai.weixin.qq.com",
    ]) {
      assert.ok(!source.includes(endpoint), `${file} 不应包含公网端点 ${endpoint}`);
    }
    for (const pattern of [
      /\bfetch\s*\(/u,
      /new WebSocket/u,
      /from "node:https?"/u,
      /from "undici"/u,
      /from "axios"/u,
      /@larksuiteoapi\/node-sdk/u,
    ]) {
      assert.ok(!pattern.test(source), `${file} 不应引用网络 API ${String(pattern)}`);
    }
  }
  const schemaBundle = await read("packages/services/src/bots/channelPlugins/schemaBundle.ts");
  assert.ok(schemaBundle.includes("http://127.0.0.1:17890"), "示例只允许回环地址");
  for (const file of ["packages/shared/src/chat-channels/index.ts", "packages/ui/src/chat-access/ChatAccessSection.tsx"]) {
    const source = await read(file);
    assert.ok(!/\bfetch\s*\(/u.test(source), `${file} 不应直接发起网络请求`);
  }
});
