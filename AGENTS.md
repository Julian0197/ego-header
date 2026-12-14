# EgoHeader 仓库约定

- **项目定位**：独立 MV3 浏览器扩展 + 零依赖 Node Native Messaging / CLI / MCP 桥接（ModHeader for Ego Lite）。
- **开发命令**：
  - `pnpm install`
  - `pnpm run dev`（watch 构建 `dist/`）
  - `pnpm run build`
  - `pnpm run typecheck`
  - `pnpm run test`（Vitest + `node --test tests/*.test.mjs`）
  - `pnpm run setup`（安装当前用户的 CLI、Codex 和 Claude Code Skill 及 Native Host）
  - `pnpm run install:native`（注册 `com.egoheader.bridge` 到 `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/`，同时兼容 ego lite 与 Chrome）
- **核心约束**：
  - 所有 DNR 会话规则必须带非空 `condition.tabIds`（跳过 `-1`），绝不退化为全局规则。
  - Agent（CLI / MCP）禁止访问 Cookie / Token 明文，只能改白名单非敏感头。
  - UI 使用纯 CSS 轻透玻璃，不引入 WebGL2 依赖；字体保持 Rex 字体栈（`"ComicShannsMono Nerd Font", "Hannotate SC", "PingFang SC"`）。
