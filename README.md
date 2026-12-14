# EgoHeader · ModHeader for Ego Lite

为 **Ego Lite** 多 Space（及 Chrome 多窗口）打造的轻量级小流量 Header 扩展：支持按 Space 隔离请求头、可视化排查 Cookie / LocalStorage / SessionStorage、并通过本机 CLI 与 MCP 让 AI Agent 直接协作管理。

## 核心特性

- **多 Space 独立小流量头（M1）**：利用 Ego Lite 普通 Space ↔ `windowId` 1:1 映射与 MV3 `declarativeNetRequest.updateSessionRules` (`tabIds`)，同一浏览器 Profile 下多个 Space 可共用登录态并同时命中不同泳道（如 Space A 走 `ppe_a`、Space B 走 `ppe_b`、Space C 不加头），互不串流。
- **轻量顺手的日常体验**：
  - 勾选 / 编辑 Header 自动实时生效，带一键 `↶ 撤销` 与 `↻ 刷新当前页生效`。
  - 工具栏图标按 Tab 展示彩色泳道短标（Badge），不点开弹窗也一眼分清当前泳道。
  - **一键嗅探当前页请求域名**，避免手敲一堆网关/BFF 域名，同时规避全站注入引发的第三方 CORS `OPTIONS` 预检失败。
  - **受控打开链接**（弹窗 / 右键菜单 / Agent `open`）：`about:blank` 占位 → 安装并回读规则 → 跳转真实 URL，仅在已安装规则覆盖标签和主文档 URL 时导航。未命中会停在空白页。浏览器原生新开标签的首请求可能早于规则安装。缓存、站点 Service Worker 及其他扩展可能影响实际网络结果。
  - 支持按预设或批量导入导出 EgoHeader v1、ModHeader V3 和 [OpenModHeader v3](https://github.com/Multivalence/OpenModHeader/blob/b35da33f5d9b5db48450f4f38c3d7cdd35f0153f/chromium/popup-security.js) 请求头 JSON。外部格式仅转换可表示的条件，排除条件、标签范围和任意正则等不支持的预设会跳过并提示。空域名预设请先补齐范围，含删除操作的预设不能导出到 ModHeader V3。文件包含原始头值，请妥善保管。
- **AI 友好 · CLI + MCP（M2）**：
  - 零外部依赖的本机三合一桥接（Native Messaging Host + Unix Socket + CLI + MCP stdio）。
  - 安装脚本注册 macOS 日常版 Chrome 与 Ego Lite 使用的 Native Host。测试版浏览器可能使用独立的注册目录。
  - 总开关和窗口授权仅本次会话有效，重启后需重新开启并授权。白名单为空时拒绝所有请求头写入。Agent 只能撤销最新的 Agent 修改，站点摘要只返回元数据，Header 查询仅显示白名单内的非敏感值。请勿把凭据放入允许读取的业务头或键名。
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
3. 固定扩展图标到工具栏，在各 Space 中点开弹窗选择泳道，首次使用内置预设须添加目标域名。改完可存为预设供下次使用。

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

# 同名 Space 用 spaces 输出的 [PID/windowId] 定位，MCP 使用 instancePid 和 space
node native/bin/ego-header.mjs get --instance 1234 --space 5678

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
