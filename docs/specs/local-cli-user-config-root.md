# Local CLI 用户配置路径跟随数据根

## 产品规则与边界

- CLI 用户级配置文件 `cli/config.json` 默认解析为 `<数据根>/cli/config.json`，其中数据根复用 `@zcode/shared/node` 的 `resolveZCodeUserRootDir(env)`（即 `<数据基目录>/.zcode`）。
- 数据基目录优先级沿用共享解析器：`ZCODE_DATA_BASE_DIR` > `ZCODE_DESKTOP_HOME_DIR` > 真实用户家目录。未设置自定义数据根时，默认路径仍是 `~/.zcode/cli/config.json`，官方版行为不变。
- `createConfig` / `createConfigWithPluginMigrations` 必须使用调用方传入的 `env` 解析缺省用户配置路径；显式 `userConfigPath` 与 `skipUserConfig` 语义不变，`getDefaultConfigPath(env)` 返回同一路径。
- 用户级 MCP（`mcp.servers`）、hooks、commands、skills、plugins 等配置都从该 CLI 用户配置文件读取；`.agents/mcp.json` 等跨工具目录与项目内 `.zcode/config.json` 保持原位置，不跟随数据根。
- **历史会话兼容**：不改变 `storage.dir`、`storage.sessionDbPath`、`ZCODE_STORAGE_DIR`、`ZCODE_SESSION_DB_PATH` 与 `resolvePath("~/...")` 的解析规则。默认会话库仍是 `~/.zcode/cli/db/db.sqlite`，不迁移、不复制旧库；升级后已有会话记录继续从原库读取。

## 所有者、接口与事件顺序

`apps/zcode-cli/packages/adapters/src/config/file-config.adapter.ts` 是 CLI 用户配置默认路径的唯一解析入口；`config-factory.ts` 只把调用方的 `env` 传给它，不保存第二份路径状态。每次装配配置时按本次请求的 `env` 解析一次用户配置层；显式路径优先。

```text
createConfig({ env, userConfigPath? })
  ├─ userConfigPath 显式提供 ──→ 直接使用该路径
  └─ 未提供 ──→ resolveZCodeUserRootDir(env)/cli/config.json
                    ├─ ZCODE_DATA_BASE_DIR=<local-home> → <local-home>/.zcode/cli/config.json
                    └─ 未设置 ─────────────────────────→ ~/.zcode/cli/config.json

会话库路径解析保持不变：storage.sessionDbPath 默认 ~/.zcode/cli/db/db.sqlite → 真实家目录。
```

## 验收

- `ZCODE_DATA_BASE_DIR=/tmp/local-home` 时，`getDefaultConfigPath(env)` 与 `createConfig({ env }).sources.user.path` 都指向 `/tmp/local-home/.zcode/cli/config.json`，并从中读取 `mcp.servers`。
- 未设置数据根时默认路径仍是 `~/.zcode/cli/config.json`。
- 显式传入 `userConfigPath` 时优先使用显式路径。
- Local 配置未设置 `storage.sessionDbPath` 时，`createConfig({ env }).config.storage.sessionDbPath` 仍为 `~/.zcode/cli/db/db.sqlite`，`getSessionDbPath` 仍解析到真实家目录下的历史会话库。
