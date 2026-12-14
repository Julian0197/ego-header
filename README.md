# EgoHeader · ModHeader for Ego Lite

为 **Ego Lite** 多 Space（及 Chrome 多窗口）打造的轻量级小流量 Header 扩展：支持按 Space 隔离请求头、可视化排查 Cookie / LocalStorage / SessionStorage、并通过本机 CLI 与 MCP 让 AI Agent 直接协作管理。

## 核心特性

- **多 Space 独立小流量头（M1）**：利用 Ego Lite 普通 Space ↔ `windowId` 1:1 映射与 MV3 `declarativeNetRequest.updateSessionRules` (`tabIds`)，同一浏览器 Profile 下多个 Space 可共用登录态并同时命中不同泳道（如 Space A 走 `ppe_a`、Space B 走 `ppe_b`、Space C 不加头），互不串流。
- **轻量顺手的日常体验**：
  - 勾选 / 编辑 Header 自动实时生效，带一键 `↶ 撤销` 与 `↻ 刷新当前页生效`。
  - 工具栏图标按 Tab 展示彩色泳道短标（Badge），不点开弹窗也一眼分清当前泳道。
  - **一键嗅探当前页请求域名**，避免手敲一堆网关/BFF 域名，同时规避全站注入引发的第三方 CORS `OPTIONS` 预检失败。
  - **受控打开链接**（弹窗 / 右键菜单 / Agent `open`）：`about:blank` 占位 → 安装并回读规则 → 跳转真实 URL，确保 SSR / 首屏 HTML 请求 100% 带头。
  - 支持导入 ModHeader V3 / OpenModHeader / EgoHeader JSON 配置。
- **AI 友好 · CLI + MCP（M2）**：
  - 零外部依赖的本机三合一桥接（Native Messaging Host + Unix Socket + CLI + MCP stdio）。
  - 注册一次 `NativeMessagingHosts` 同时兼容 **ego lite** 与 **Chrome**。
  - 严格人机权限分离：Agent 仅操作用户授权的 Space 与白名单非敏感头，Cookie/Token 明文绝不暴露给模型。
- **站点数据可视化（M3）**：
  - 清晰区分「🌐 跨 Space 共享（Cookie / localStorage）」与「🖥 单标签隔离（sessionStorage）」。
  - 内置原文编辑、JSON 格式化、JWT 解码、敏感值默认打码查看/复制/单项删除，以及跨 Space / 跨标签差异对比。
- **纯 CSS 轻透玻璃 + Rex 同款字体**：使用 `"ComicShannsMono Nerd Font", "Hannotate SC", "PingFang SC"`，零 WebGL2 冷启动开销。

## 快速开始

### 1. 构建并加载浏览器扩展

```bash
pnpm install
pnpm run build
```

打开 Ego Lite（或 Chrome）访问 `chrome://extensions`：
1. 开启右上角「开发者模式」；
2. 点击「加载已解压的扩展程序」，选择 `ego-header/dist` 目录；
3. 固定扩展图标到工具栏，在各 Space 中点开弹窗选择泳道即可使用。

### 2. 启用 AI Agent 桥接（CLI & MCP）

```bash
# 1) 注册 Native Messaging Host（写入 ~/Library/Application Support/Google/Chrome/NativeMessagingHosts/，ego lite 与 Chrome 共用）
pnpm run install:native

# 2) 在扩展完整管理页 -> Agent 标签页开启「本机桥接总开关」，并勾选允许 Agent 操作的 Space

# 3) 测试 CLI
node native/bin/ego-header.mjs spaces
node native/bin/ego-header.mjs set --space "Space A" x-tt-env=ppe_fix
node native/bin/ego-header.mjs open --space "Space A" https://finance.example.test/settlement
node native/bin/ego-header.mjs undo --space "Space A"

# 4) 获取 MCP 配置（添加到 Codex / Claude / Cursor / Antigravity MCP 配置）
node native/bin/ego-header.mjs mcp-config
```

## 开发与验证

```bash
pnpm run dev        # 监听模式构建 dist/
pnpm run typecheck  # TypeScript 类型检查
pnpm run test       # 运行 Vitest 单元测试 + Native Bridge/MCP 集成测试
pnpm run check      # 全量检查（typecheck + test + build）
```
