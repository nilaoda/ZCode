# ZCode 内网部署指南

面向把 ZCode 部署到隔离网络、只接入自建本地模型的场景。改造的完整外部网络行为清单见
[`INTRANET-NETWORK-AUDIT.md`](../INTRANET-NETWORK-AUDIT.md)。

---

## 0. 已移除的能力（本版本默认行为）

**外部登录服务已整体移除**，应用不需要、也不提供任何账号登录。

| 已移除                                   | 实现位置                                         | 说明                                                                                                                 |
| ---------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| OAuth provider（zai / bigmodel）         | `packages/services/src/oauth/providers/index.ts` | 工厂恒定返回空数组；`zaiProviderAdapter` / `bigmodelProviderAdapter` / 两个 providerConfig 及 `runtimeConfig` 已删除 |
| OAuth 401 退出判定中的业务 token 分支    | `oauth/oauthUnauthorizedRequest.ts`              | 只保留 ZCode 平台 JWT 判定                                                                                           |
| 启动时「无可用 Provider 就强制登录」门禁 | `packages/ui/src/lib/rootStartupGate.ts`         | `shouldEnableProviderAvailabilityLoginEntryGuard()` 返回 `false`，冷启动直接进工作台                                 |
| UI 登录入口                              | `packages/ui/src/Root.tsx`                       | 不再传入 `onLogin`，登录按钮自动隐藏                                                                                 |
| 云端 Provider 与模板                     | `config/provider/zcode-builtin.json`             | 见 §3.3，内置目录已是纯本地版本                                                                                      |

**结果**：冷启动直接进入工作台；没有模型时用户到「设置 → 模型供应商 → 新增」自行添加
本地模型即可，不会被任何登录页拦住。

> 仍未删除（不可达，属后续清理项）：`WelcomeScreen.tsx`、`LoginApiKeyForm.tsx`、
> `root/useRootOAuthEffects.ts` 等 OAuth 会话恢复钩子，以及 `onLogin` 属性的透传链路。
> 它们已无任何可达路径，但删除涉及跨组件改动，未在本次一并处理。

---

## 1. 改造总览

Local 发行版禁用应用自带的官方云请求。用户主动配置的模型、MCP、浏览器和 WebFetch 保留。下文的代理与 CA 配置适用于这些用户服务；产品端点和官方 CDN 环境变量不能重新启用内置云功能。

| 能力                    | 状态                                           |
| ----------------------- | ---------------------------------------------- |
| **外部登录（OAuth）**   | **已整体移除**，应用无需登录                   |
| **内置 Provider 目录**  | **已收敛为纯本地**，只能新增自定义 Provider    |
| 产品后端地址            | Local 强制禁用内置产品请求 |
| 出站代理 / 自签 CA      | 环境变量，覆盖 Electron、模型请求、MCP、子进程 |
| 遥测 / ARMS RUM         | Local 强制关闭 |
| 插件 CDN（目录 + 资源） | 内置插件随包提供，不自动访问公共来源 |
| WebFetch 私网访问       | 环境变量白名单（本分支改造）                   |
| 本地模型                | 通过 Provider 配置接入，无需改代码             |

---

## 2. 快速开始

### 2.1 先确认配置从哪里生效

这决定了配置该写在哪里。**安装后的桌面 App 不读 `.env` 文件**，这点很容易踩坑。

| 运行形态                                | `.env` 是否生效 | 说明                                                                                                       |
| --------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------- |
| CLI / TUI（`zcode`）                    | ✅ 生效         | 从当前工作目录**向上逐级**查找 `.env`；已有 `process.env` 优先于文件（`dotenv` 以 `override: false` 加载） |
| 桌面 App — 开发态（`pnpm dev:desktop`） | ✅ 生效         | 读仓库根与 `packages/desktop` 下的 `.env` / `.env.local`                                                   |
| 桌面 App — **安装包**                   | ❌ **不生效**   | `loadHostProcessEnvFromLocalFiles()` 在打包模式下直接 return，只保留一个打包标记                           |
| Web 开发服务器                          | 构建期读取      | Vite `loadEnv`                                                                                             |

依据：`packages/desktop/src/main/desktopRuntimeEnv.ts:154`（打包模式提前返回）与
`apps/zcode-cli/packages/cli/src/env.ts:74`（CLI 向上查找 `.env`）。

打包后的桌面 App 有三条配置途径：

1. **构建期注入** —— 推荐用于分发。构建时把 `.env` 放在仓库根，Vite 会通过
   `__ZCODE_ENDPOINT_ENV__` 把 `pickProductEndpointEnv` 白名单里的公开链接编进产物。
   Local 仍强制禁用官方云能力；公开端点编译配置不作为恢复这些功能的入口。用户模型在设置中配置。

2. **操作系统级环境变量** —— 覆盖构建期未注入的部分（代理、CA、Provider 路径等）。
   - macOS：`launchctl setenv ZCODE_HTTP_PROXY http://proxy.intranet.example.com:8080`
     （对 GUI 启动的 App 生效，需重启 App；注销后失效）
   - Windows：用户级或系统级环境变量（`setx` 或「系统属性 → 环境变量」）
   - Linux：`~/.config/environment.d/*.conf`，或 desktop entry 里写 `Exec=env VAR=... zcode`

3. **Provider 配置** —— 安装包内固定读 `<resources>/config/provider/zcode-builtin.json`。
   要用外部文件，必须通过 `ZCODE_BUILTIN_PROVIDER_CONFIG_FILE` 指向（依赖途径 2）。

> ⚠️ 上面「安装包」这条路径**未经端到端验证**——当前环境无法构建安装包。
> 首次部署请按第 8 节清单逐项确认。

### 2.2 操作步骤

**CLI / TUI 或开发态：**

1. `cp .env.intranet.example .env`
2. 按用户服务环境修改代理 / CA；无需配置产品端点或官方插件 CDN
3. 准备两个 Provider 配置文件，路径写进 `ZCODE_BUILTIN_PROVIDER_CONFIG_FILE` 与
   `ZCODE_PERSONAL_PROVIDER_CONFIG_FILE`（**必须同时提供**，只给一个会在启动时抛错）
4. 启动并按第 8 节验证

**分发安装包：**

1. 在构建机上把 `.env` 放在仓库根，再构建 Local 桌面安装包（内置离线插件及图表地图资源）
2. 其余运行时变量用 OS 级环境变量下发（见 2.1 途径 2）

---

## 3. 本地模型接入

### 3.1 支持的接口类型

`ProviderApiConfig.type` 只接受三种取值：

| 取值                      | 适用                                                    |
| ------------------------- | ------------------------------------------------------- |
| `openai-chat-completions` | vLLM、Ollama、LM Studio、SGLang、TGI 等 OpenAI 兼容服务 |
| `openai-responses`        | OpenAI Responses API 兼容实现                           |
| `anthropic-messages`      | Anthropic Messages API 兼容实现                         |

`baseUrl` 可以是任意 `http` / `https` 地址，因此内网自建服务直接填内网地址即可。

> 官方 Coding Plan 网关重写只对两条**精确匹配**的官方端点生效
> （`open.bigmodel.cn/api/anthropic/v1/messages` 与 `api.z.ai/api/anthropic/v1/messages`），
> 自建 Provider 不会被改写。

### 3.2 个人 Provider 配置

把 [`config/provider/local-models.example.json`](../config/provider/local-models.example.json)
复制到内网路径并按实际服务地址修改：

```json
{
  "schemaVersion": 1,
  "config": {
    "providerOrder": ["intranet-vllm"],
    "providerConfigRules": [
      {
        "providerId": "intranet-vllm",
        "providerName": "intranet-vllm",
        "enabled": true,
        "config": {
          "group": "standard-personal",
          "access": { "type": "api-key", "apiKey": "REPLACE_WITH_LOCAL_TOKEN" },
          "api": { "type": "openai-chat-completions", "baseUrl": "http://10.0.0.5:8000/v1" },
          "personalModelIds": ["qwen3-coder-30b"],
          "modelOrder": ["qwen3-coder-30b"]
        }
      }
    ],
    "modelConfigRules": {
      "providerModelRules": [
        {
          "providerId": "intranet-vllm",
          "modelId": "qwen3-coder-30b",
          "config": { "enabled": true }
        }
      ],
      "manualProviderModelRules": []
    }
  }
}
```

约束（schema 为 `.strict()`，多写字段会被拒绝）：

- `providerId` 不能以 `account:` 开头（该前缀保留给内置账号 Provider）。
- `config.group` 个人 Provider 只能取 `standard-personal`。
- 个人 Provider 不能声明 `builtinModelIds`。
- 同一个 `providerId` / `modelId` 不能同时出现在 `providerModelRules` 与
  `manualProviderModelRules` 中。

### 3.3 内置目录已是纯本地（默认行为）

`config/provider/zcode-builtin.json` 已改造为**只服务本地模型**的版本，无需额外配置：

| 已清空                                                | 原因                                                                                                                     |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `providerConfigRules.providerRules`（8 条）           | 全部是 `account:zai-*` / `account:bigmodel-*` 订阅套餐 Provider，依赖外部登录                                            |
| `providerConfigRules.templateRules`（20 条）          | zai / bigmodel / OpenAI / Anthropic / DeepSeek / Moonshot / MiniMax / 通义 / 小米 / OpenRouter / opencode 等云端服务模板 |
| `modelConfigRules.builtinProviderModelRules`（26 条） | 引用已移除的 provider id                                                                                                 |
| `modelConfigRules.templateModelRules`（244 条）       | 引用已移除的 template id                                                                                                 |

**刻意保留** `modelConfigRules` 中的 `modelRules`（84）/ `modelApiRules`（72）/
`providerSiteRules`（52）：这些是按「模型名 / baseUrl」匹配的能力元数据，其中包含
`modelMatch: ".*"` 的兜底规则（默认上下文窗口等）。清空它们会连兜底默认值一起丢掉，
反而让本地模型的能力解析退化。保留的规则不会被云端服务触发，因为对应的 baseUrl 不会出现。

结果：设置页只能新增自定义 Provider，不再出现任何云端供应商。新增入口在
「设置 → 模型供应商 → 新增」，填任意 `baseUrl` 与协议类型即可（见 3.2）。

> ⚠️ **`revision` 被刻意钉在 `999999`，不要改小。**
>
> 内置目录不是静态的：应用运行时会从产品 Endpoint 拉取官方内置配置并按
> **revision 高者胜**的规则覆盖本地（`selectReleaseCandidate` 取较高 revision；
> `applyRemoteRelease` 在 `release.revision < current.revision` 时判为 `stale` 并跳过）。
> 若本地 revision 只比官方大一点（例如官方 30、本地 31），官方下次发布就会
> **把清空后的纯本地目录覆盖回完整的云端供应商列表**——即使机器能上外网，
> 你的"纯本地"也会在一小时内失效。
>
> 钉到远高于官方发布序列的值后，远端永远被判为 `stale`，本地目录稳定生效。
>
> 相关代码：`packages/provider-node/src/zcode-builtin-provider-config-source.ts`
> （`selectReleaseCandidate` / `applyRemoteRelease`）、
> `packages/provider-node/src/zcode-builtin-remote-synchronizer.ts`（默认 1 小时一次）。
> 这条刷新在桌面端是**活跃的**（`EndpointScopedZCodeBuiltinSource` 内部会创建同步器）。

> `revision` 是缓存失效计数器，后续修改该文件时**必须保持 999999**；
> 若确实需要本地更新，改成更大的值即可，但不要降到官方量级。
> 文件受 `decodeZCodeBuiltinRelease` 校验（`scripts/builtin-provider-config.mjs`
> 在构建期复用同一校验），字段写错会在构建期直接失败。

---

## 4. WebFetch 内网放行

WebFetch 工具默认只允许公网目标，会拒绝 `localhost`、`*.local` 与全部私网 / 特殊用途 IP。
内网部署通过白名单显式放行：

```bash
ZCODE_WEBFETCH_ALLOW_PRIVATE_HOSTS=.intranet.example.com,10.0.0.0/8,192.168.0.0/16
```

| 写法                       | 语义                                                              |
| -------------------------- | ----------------------------------------------------------------- |
| `*`                        | 放行全部私网目标（等价于关闭该策略）                              |
| `.intranet.example.com`    | 后缀匹配，命中 `intranet.example.com` 与 `*.intranet.example.com` |
| `*.intranet.example.com`   | 同上，两种写法等价                                                |
| `git.intranet.example.com` | 精确匹配该主机名                                                  |
| `10.0.0.0/8`               | 字面量 IP 的 CIDR 匹配，IPv4 / IPv6 均可                          |

行为说明：

- **未配置时行为与改造前完全一致**，公网目标不受影响。
- 命中放行的目标**同时跳过 `http → https` 强制升级**。内网服务通常只监听明文 HTTP，
  强制升级会让放行形同虚设。请只把确实可信的地址写进白名单。
- 该策略由 `apps/zcode-cli/packages/core/src/tool/handlers/webfetch-private-egress.ts`
  单独拥有；URL 形态过滤与出站前复核两处都调用它，不会出现两套匹配逻辑。

---

## 5. 插件与插件商店

Local 发行版只使用随包资源：不初始化默认公共市场，不刷新旧安装中的官方在线来源，也不下载官方图标。用户明确添加的自定义来源仍可访问公司镜像或自行选择的地址。

### 内置插件

| 能力 | 随包插件 |
| ---- | -------- |
| 浏览器与 REPL | `browser-use`、`node-repl-host` |
| 视觉助手 | `vision-assistant`；在全局模型设置中选择备用视觉模型 |
| 交互图表与地图 | `visualize`；脚本和地图数据离线提供 |
| 文档 | `documents`、`pdf`、`presentations`、`spreadsheets` |
| 创建与指导 | `skill-creator`、`plugin-creator`、`zcode-guide` |
| 历史恢复 | `restore-legacy-sessions`；按需启用 |

官方搜图云服务、模拟器下载和 Computer Use 未恢复。桌面、远程资源暂存与 SEA 分发复用同一插件清单；资源缺失时构建明确失败，不在运行时联网补齐。

Gen UI 使用随包脚本和数据。已知固定资源地址在沙箱内重定向至本地文件，其它自动 HTTP(S) 资源在 Local 模式被拒绝。用户点击普通外链、主动浏览、WebFetch 或自定义模型请求继续可用。

---

## 6. 遥测

Local 身份在构建与运行两侧强制关闭遥测、ARMS 和自动更新，即使私有构建默认配置或环境变量提供了端点也不会启用。浏览器和主进程不初始化 ARMS SDK；营销、奖励、云内容下载及官方加速在 IO 前短路。用户已有官方凭据不能绕过此策略。

其它产品身份使用 `scripts/build-time-config.mjs` 的可选构建配置；这不影响 Local 的禁止规则。

---

## 7. 构建与发布

构建流水线见 [`.github/workflows/`](../.github/workflows/)：

| 工作流              | 用途                                                              |
| ------------------- | ----------------------------------------------------------------- |
| `placeholder.yml`   | 占位，仅用于启用 Actions 页面的手动运行按钮                       |
| `verify.yml`        | 手动跑 `pnpm typecheck` / `pnpm lint` / `pnpm architecture:check` |
| `build-desktop.yml` | 构建 Windows / macOS 桌面安装包                                   |
| `build-cli.yml`     | 构建 Windows / macOS 命令行运行包                                 |

**所有工作流都只配置了 `workflow_dispatch`，没有任何自动触发器**——不会因为 push、
tag 或 PR 自动消耗构建资源。全部从 Actions 页面点 **Run workflow** 手动启动。

- 产物每次运行都上传为 Actions artifacts，保留 1 天。
- 在 `release_tag` 输入框填写 tag 名（或从 tag ref 手动运行），才会额外上传到 GitHub Release。
- `build-desktop.yml` 的 `preview_identity` 输入默认开启，产出可与官方版并存的包（见第 8 节）。
- `build-cli.yml` 的 `dist_base_url` 用于生成 `install.sh` 的下载根地址，留空则默认指向
  `https://github.com/<owner>/<repo>/releases/latest/download/`。

> 两个构建流水线都会显式注入 `ZCODE_ENV=production`。缺少它时 `ZCODE_ENV` 会回退为 `test`，
> 导致产品身份变成 Preview、产物名被加 `_TEST` 后缀、包内指向测试后端。

> Windows 任务固定用 `windows-2022` 而非 `windows-2025`：后者预装 Visual Studio 2026
> （版本号 18），node-gyp 11.5.0 不识别该版本，会让 `ssh2` 的可选加速模块 `cpu-features`
> 编译失败（不致命，但日志噪音大）。`windows-2022` 预装 VS 2022，可正常识别。
> 待 node-gyp 支持 VS 18 后可改回。

---

## 8. 与官方版本共存

目标是让本版本与官方 ZCode **并排安装、同时运行、互不干扰**。构建时启用 Local 身份即可，
**装完默认就是隔离的，不需要任何环境变量**。

### 8.1 桌面端：Local 身份

构建时设 `ZCODE_LOCAL_IDENTITY=1`（对应 `build-desktop.yml` 的 `local_identity` 输入，
默认开启）。它与 `ZCODE_ENV` 是**两个独立的轴**：前者决定产品身份，后者决定后端环境。

|                        | 官方版            | 本版本（Local 身份）             |
| ---------------------- | ----------------- | -------------------------------- |
| `productName`          | `ZCode`           | `ZCode Local`                    |
| `appId`                | `dev.zcode.app`   | `dev.zcode.app.local`            |
| Electron `userData`    | `<appData>/ZCode` | `<appData>/ZCode Local`          |
| **业务数据根**         | `~/.zcode`        | **`~/.zcode-local-home/.zcode`** |
| CUA Helper 安装目录    | 默认 variant      | `local` variant                  |
| Linux 可执行 / 包名    | `zcode`           | `zcode-local`                    |
| Windows AppUserModelId | `dev.zcode.app`   | `dev.zcode.app.local`            |
| 产物文件名             | `ZCode-<版本>-…`  | `ZCode Local-<版本>-…`           |

因此两版有各自的应用包、各自的 Electron 状态目录、各自的业务数据根，
同时运行不会触发单实例锁冲突，也不会互相覆盖任务、设置、凭据或插件缓存。

`ZCODE_ENV=production` 保证产物名不带 `_TEST` 后缀——该后缀标记的是**后端环境**而非身份。

依据：`packages/desktop/scripts/desktop-product-identity.mjs`、
`packages/desktop/src/main/desktopDataBaseDirBootstrap.ts`、
`packages/desktop/src/main/desktopRuntimeEnv.ts`、`packages/desktop/src/main/index.ts:261-272`。

**用户级配置与日志也已隔离**。仓库里原本散落着大量按真实家目录解析的 `~/.zcode/**`
路径（用户命令、技能、插件、CLI 配置与 MCP 配置、AGENTS.md、日志、rollout、
workflows、hook 信任库等），它们不会跟随自定义数据根。现已统一收敛到
`@zcode/shared/node` 的 `resolveZCodeUserRootDir()`：

| 原先路径                               | 现在                        | 说明                     |
| -------------------------------------- | --------------------------- | ------------------------ |
| `~/.zcode/commands`                    | `<数据根>/commands`         | 用户级 slash 命令        |
| `~/.zcode/skills`、`~/.zcode/plugins`  | `<数据根>/…`                | 用户级技能与插件         |
| `~/.zcode/cli/config.json`             | `<数据根>/cli/config.json`  | CLI 与 MCP 用户配置      |
| `~/.zcode/AGENTS.md`                   | `<数据根>/AGENTS.md`        | 用户级指令               |
| `~/.zcode/cli/db/db.sqlite`            | 保持 `~/.zcode/cli/db/db.sqlite` | CLI 会话库（兼容历史会话，暂不迁移） |
| `~/.zcode/cli/log`、`rollout`、`debug` | `<数据根>/…`                | 日志与轨迹               |
| `~/.zcode/workflows`、`security/…`     | `<数据根>/…`                | 脚本工作流与 hook 信任库 |

> CLI 用户配置（含 `mcp.servers`）由 CLI 按 `ZCODE_DATA_BASE_DIR` 从 `<数据根>/cli/config.json` 读取；
> CLI 会话库默认路径保持不变，避免影响历史会话读取。详见
> [local-cli-user-config-root.md](specs/local-cli-user-config-root.md)。

**仍然共用（刻意不改）**：

| 路径                                 | 为什么不动                                                                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `~/.claude`、`~/.agents`、`~/.codex` | **跨工具**配置约定，与 Claude Code / Codex 等共享；改掉会把别的工具的配置搬到它们不认识的位置。由 `resolveAgentConfigBaseDir()` 按路径首段判断，只有 `.zcode` 跟随数据根 |
| `~/Library`、`AppData` 等 OS 目录    | Chrome/Chromium 探测、Finder 集成等系统级资源                                                                                                                            |
| 用户显式设置的 `ZCODE_STORAGE_DIR`   | 优先级高于身份默认值，用户指定即生效                                                                                                                                     |

实现入口：`packages/shared/src/node/zcodeUserRoot.ts`。选它是因为
`apps/zcode-cli/*` 全树都不依赖 `@zcode/services`，`@zcode/shared` 是唯一公共依赖。
`packages/services` 内部仍优先用自己的 `getZCodeDataRootDir()`（额外支持运行时
`setDataBaseDir()`），桌面主进程在调用它的同时会把同一个值写入
`ZCODE_DATA_BASE_DIR`，保证两套机制与子进程解析到同一个根。

### 8.2 为什么另起 Local 身份，而不是复用 Preview

上游已有 `ZCODE_PREVIEW_IDENTITY=1` 的 Preview 身份，但它**有意与正式版共享业务数据**
（`desktopRuntimeEnv.ts` 注释：「Preview 与生产版共享任务、配置和凭据……不改写
ZCODE_HOME / ZCODE_DATA_BASE_DIR 业务数据根」）——上游的用途是让 Preview 用户拿真实数据试用。

本版本的需求相反，所以新增了第三种身份：

| 身份         | 应用名        | 业务数据根                   | 用途                    |
| ------------ | ------------- | ---------------------------- | ----------------------- |
| `production` | ZCode         | `~/.zcode`                   | 官方正式版              |
| `preview`    | ZCode Preview | `~/.zcode`（有意共享）       | 上游的试用包            |
| `local`      | ZCode Local   | `~/.zcode-local-home/.zcode` | 自建 / 纯本地模型发行版 |

三种身份的 `appId` 与 `productName` 互不相同。所有 `=== "production"` 的既有判断
（自动更新、正式版专属菜单等）会让 Local 自然落入「非正式版」分支，这正是预期行为。

数据根的优先级：显式 `ZCODE_DATA_BASE_DIR` > 设置里的 `dataBaseDir` > 身份默认值。
前两者仍然生效，不会被身份默认值覆盖。

### 8.3 CLI：需要显式改名

CLI 运行包的 `install.sh` 默认装到 `~/.zcode/runtime`，并在 `~/.local/bin` 建
`zcode` 命令——**会直接覆盖官方 CLI**。三个变量可避免冲突：

```bash
ZCODE_DIST_HOME="$HOME/.zcode-local-home/runtime" \
ZCODE_DIST_BIN_DIR="$HOME/.local/bin" \
ZCODE_DIST_COMMAND_NAME="zcode-local" \
sh install.sh
```

`ZCODE_DIST_COMMAND_NAME` 是本分支新增的开关（默认 `zcode`，不改变原有行为），
只影响生成的 wrapper 文件名，运行包内部的 `bin/zcode.mjs` 路径不变。

> Windows 没有对应的安装脚本，只能手动解压；命令名冲突需自行处理 PATH。
>
> CLI 侧没有「身份」概念，数据根同样由 `ZCODE_DATA_BASE_DIR` 控制——
> 想与官方 CLI 隔离，需要自行设置它。

### 8.4 现状小结

| 项                                             | 状态                                   |
| ---------------------------------------------- | -------------------------------------- |
| 桌面端并排安装 / 同时运行                      | 默认启用（Local 身份）                 |
| 桌面端业务数据隔离                             | **默认启用**，装完即隔离，无需环境变量 |
| 桌面端 Electron 状态隔离                       | 默认启用                               |
| 用户级配置 / 日志 / CLI 会话库                 | **默认启用**，随数据根走               |
| 跨工具目录（`.claude` / `.agents` / `.codex`） | 共用（刻意，属跨工具约定）             |
| CLI 并存                                       | 需手动传三个变量改名与改路径           |
| CLI 数据隔离                                   | 需自行设 `ZCODE_DATA_BASE_DIR`         |

> Local 身份的 Dynamic Workflow 灰度不做强制开启（该行为只对 Preview 身份生效），
> 因此 Local 包使用 Host 端默认档位。

---

## 9. 验证清单

内网部署完成后建议逐项确认：

- [ ] 确认配置确实生效：CLI 用 `.env`；**安装包用 OS 级环境变量或构建期注入**（见 2.1）
- [ ] 应用启动无 `ZCODE_PLUGIN_SEED_INCOMPLETE` 类告警
- [ ] 设置页模型选择器只出现内网 Provider
- [ ] 向本地模型发起一次对话，确认无出网
- [ ] 插件商店能加载（指向内网镜像时）
- [ ] WebFetch 能读取白名单内的内网地址，且白名单外的私网地址仍被拒绝
- [ ] 断网（或抓包）确认无遥测上报
- [ ] 代理环境下 MCP server 与 Bash 工具能正常出网
- [ ] 与官方版共存时：两版可同时启动，且业务数据互不覆盖（见 8.1）
- [ ] 确认本版本数据落在 `~/.zcode-local-home/.zcode`，而非官方版的 `~/.zcode`

---

## 10. 运行时出网清单（终审）

**Local 档位默认安装后，运行时主动出网为 0 条。** 下面记录曾经的路径及其现状。

### 10.1 已主动关闭的两条

这两条曾经是**默认会发生**的请求。现在由 Local 档位在 Host 进程环境里关掉，
不需要任何运维配置：

| 行为                                          | 关闭方式                           | 关闭后的行为                                                                                       |
| --------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------- |
| 拉取客户端配置 `<端点>/api/v1/client/configs` | `ZCODE_DISABLE_PRODUCT_ENDPOINT=1` | `clientConfigService` 与 `bigmodelCodingPlanSubscriptionProvider` 两个源头都直接返回空值，不建请求 |
| 刷新内置 Provider 目录（默认最多 1 小时一次） | 同上                               | `EndpointScopedZCodeBuiltinSource` 不再创建远端同步器：不发请求、不写刷新控制文件                  |

`ZCODE_DISABLE_PRODUCT_ENDPOINT` 是本次改造新增的开关
（`packages/shared/src/env.ts`），语义是「禁用一切指向产品 Endpoint 的自动请求」。

**它不影响模型请求** —— 模型走各自 Provider 的 `baseUrl`，不经过产品 Endpoint。
**它会连同用户主动触发的上传一起拦下**（反馈上报、会话分享等）—— 这些数据本来
就要传到 z.ai / bigmodel，屏蔽它们正是本开关的目的；对应的 UI 入口也已在
Local 档位隐藏，避免用户点了才失败。

### 10.1b 客户端层兜底拦截

除上面两条外，还有一条**覆盖全部上传路径**的兜底：`NodeApiClient.request`
（`packages/services/src/providers/api/nodeApiClient.ts`）在请求目标等于产品端点
origin 时直接抛错。反馈上报、会话分享、计费、额度、团队组织等全部走这个客户端，
因此在客户端层拦一次即可全覆盖，不会漏掉某条调用链。

排查时发现**两处绕过该客户端**的独立请求，已各自单独拦：

| 位置                                                       | 用途                                                                   |
| ---------------------------------------------------------- | ---------------------------------------------------------------------- |
| `packages/desktop/src/main/desktopContextPromptRollout.ts` | 用 Electron `net.request` 拉 `/api/v1/client/configs`                  |
| `packages/desktop/src/main/forceUpdateGuard.ts`            | 用 Electron `net.request` 拉强更配置（抛错走既有离线降级，不影响启动） |

新增此类直连请求时，记得同步加门禁 —— 客户端层的拦截盖不到它们。

**为什么必须真正关掉请求、而不是只让结果失效**：内置目录的优先级规则是
「revision 高者胜」（`selectReleaseCandidate`）。把本地 revision 钉到 999999
只能保证远端结果**被忽略**，请求本身照样会发出去 —— 对「默认零出网」的要求
这是不够的。revision 钉定作为纵深防御保留（防止将来有人关掉开关后本地目录被覆盖）。

### 10.2 动态工作流灰度：用既有开关短路

`packages/ui/src/Root.tsx` 的 `useDynamicWorkflowAvailabilityLoader` 在**应用启动时**
会读取动态工作流灰度配置。这条走的是既有开关 `ZCODE_DYNAMIC_WORKFLOW_MODE` ——
`getDynamicWorkflowClientConfig` 会**在任何网络动作之前**用本地覆盖裁决，命中即返回。
Local 档位由桌面主进程固定写入 `alwaysOn`（与 Preview 一致），因此这次请求不会发生，
同时保留该功能。运维可用 OS 级环境变量覆盖为 `disabled`。

### 10.3 已失效或本就按需

| 行为                                  | 现状                                                                             |
| ------------------------------------- | -------------------------------------------------------------------------------- |
| OAuth 授权 / token 交换与刷新         | 已整体移除（见第 0 节），无可达路径                                              |
| 遥测 / ARMS RUM / OTLP                | 端点默认空且**不内嵌进产物**，解析器无端点即返回 `undefined`，不启动 exporter    |
| 自动更新                              | Local 身份不启用（`enabled: flavor === "production"`）                           |
| 登录态相关的计费 / 团队 / 额度 / 反馈 | Local UI 不挂载，反馈与营销等实际 IO 出口也拒绝请求                                                         |
| 插件商店目录与资源                    | 公共来源不创建、不自动刷新；内置资源随包交付；用户自定义来源保留 |
| WebSearch                             | 走模型原生能力，无独立端点                                                       |
| Node 运行时下载                       | 构建期行为，`ZCODE_NODE_DIST_MIRROR` 可换源                                      |

### 10.4 一处隐患（当前不会触发）

`packages/ui/src/components/ai-elements/persona.tsx` 里 6 个 `.riv` 动画写死了
`https://ejiidnob33g9ap1r.public.blob.vercel-storage.com/...`。该组件**当前没有任何地方引用**
（全仓 64 处 `ai-elements/*` 引用中不含 `persona`），所以不会加载。但若将来接上这个组件，
在无外网环境会加载失败。届时需要把 `.riv` 资源本地化。

### 10.5 若需要恢复联网能力

Local 产品身份优先于环境变量，不能通过 `ZCODE_DISABLE_PRODUCT_ENDPOINT=0` 或端点配置恢复官方云请求。用户主动配置的服务不受此限制。

SSH/WSL 远程运行时在 Local 版不会自动下载官方 CDN 资源。请使用已有缓存/本地开发资源，或主动配置 `ZCODE_REMOTE_ASSET_CDN_BASE_URL` 为所需镜像；未配置时不会回退到官方站点。
