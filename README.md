# EgoHeader · ModHeader for Ego Lite

> **为 Ego Lite 多 Space（及 Chrome 多窗口）打造的轻量级小流量请求头扩展**
> 按 Space 隔离小流量 Header · 站点 Cookie / Storage 可视化排查 · 原生支持 AI Agent（CLI & MCP）直控

![Manifest V3](https://img.shields.io/badge/Chrome%20Extension-Manifest%20V3-0284c7)
![Ego Lite & Chrome](https://img.shields.io/badge/Browser-Ego%20Lite%20%26%20Chrome-059669)
![AI Native](https://img.shields.io/badge/AI%20Ready-CLI%20%2B%20MCP-7c3aed)

---

## 为什么做 EgoHeader？

在 **Ego Lite** 中，我们经常会在**同一个浏览器 Profile（共用登录态）**下开多个 **Space** 同时联调同一个业务地址——例如：
- **Space A（结算联调）** 走小流量泳道 `x-tt-env: ppe_settle_a`
- **Space B（回归对照）** 走对照泳道 `x-tt-env: ppe_settle_b`
- **Space C（日常浏览）** 不带任何测试头

传统的 ModHeader 同一时刻只能激活**一套全局配置**，切了 Space B 就会把 Space A 的后台请求一起切掉。**EgoHeader** 专为多 Space 并发联调设计：不同 Space 各自独立挂一套 Header，共用登录态且互不串流，日常在弹窗里点一下就能秒切泳道；还可以直接让 **Codex / Claude Code / Antigravity / Cursor** 通过 MCP 或 CLI 帮你切环境、受控打开验证页、检查站点状态并一键撤销。

<p align="center">
  <img src="docs/images/popup-headers.png" alt="EgoHeader 日常弹窗 · Headers 视图" width="380" />
  &nbsp;&nbsp;&nbsp;
  <img src="docs/images/popup-site-data.png" alt="EgoHeader 日常弹窗 · 站点数据视图" width="380" />
</p>

---

## 目录

- [一、Ego Lite 多 Space 隔离原理与典型场景](#一ego-lite-多-space-隔离原理与典型场景)
- [二、3 分钟快速安装](#二3-分钟快速安装)
- [三、插件使用指南（配截图）](#三插件使用指南配截图)
- [四、让 AI Agent 直接使用 EgoHeader（MCP & CLI）](#四让-ai-agent-直接使用-egoheadermcp--cli)
- [五、从 ModHeader / OpenModHeader 迁移配置](#五从-modheader--openmodheader-迁移配置)
- [六、常见问题与已知边界（FAQ）](#六常见问题与已知边界faq)
- [七、本地开发与测试](#七本地开发与测试)

---

## 一、Ego Lite 多 Space 隔离原理与典型场景

### 1. 同一个 Profile，多 Space 并发联调对照

假设你在 Ego Lite 同一个 Profile 下开了三个普通 Space，A 和 B 同时访问 `https://finance.example.test/settlement`（后端接口在 `https://api.example.test`）：

| 场景 | 结算联调 A（Space A） | 回归对照 B（Space B） | 日常浏览 C（Space C） |
| --- | --- | --- | --- |
| **绑定的小流量头** | `x-use-ppe: 1`<br>`x-tt-env: ppe_settle_a` | `x-use-ppe: 1`<br>`x-tt-env: ppe_settle_b` | 未绑定（不加头） |
| **工具栏图标 Badge** | 蓝底 `PPE-A` | 绿底 `PPE-B` | 无 Badge |
| **切到 B 后，A 在后台轮询** | 仍发 `ppe_settle_a` | 发 `ppe_settle_b` | 不带头 |
| **让 AI 把 A 切到 `ppe_fix`** | 仅更新 Space A，支持一键撤销 | 保持 `ppe_settle_b` 不变 | 无影响 |
| **Cookie / Storage 边界** | 请求头按 Space 隔离；Cookie / `localStorage` 与同 Profile 同源共享，`sessionStorage` 按单标签隔离 | 界面明确标注共享范围，切泳道**不会**清缓存或改登录态 | 修改共享 Cookie/Local 时会明确提示波及范围 |

### 2. 底层如何做到互不串流？

在 Ego Lite 中，每个普通 Space 在 Chromium 扩展视角下对应一个独立的 `windowId`。EgoHeader 后台实时跟踪各窗口内的标签增删与跨窗移动，将每个 Space 的 `tabIds` 编译为独立的 MV3 `declarativeNetRequest.updateSessionRules` 规则：

```mermaid
flowchart LR
  SA["Space A (windowId #1)"] -->|"tabIds: [11, 12]"| R1["DNR Session Rule #1<br/>x-tt-env: ppe_settle_a"]
  SB["Space B (windowId #2)"] -->|"tabIds: [21]"| R2["DNR Session Rule #2<br/>x-tt-env: ppe_settle_b"]
  SC["Space C (未绑定)"] -->|"不生成规则"| R3["原始请求（0 注入）"]
  R1 --> NET["同源业务与 API 网关<br/>共用登录态，流量严格分流"]
  R2 --> NET
  R3 --> NET
```

> **关于首屏 SSR / HTML 请求（受控打开）**：如果你通过浏览器原生 `Cmd+T` 或页面 `target="_blank"` 新开标签，浏览器可能会在扩展收到 `tabs.onCreated` 之前就发出第一个主文档请求。对首屏分流敏感的页面，使用 EgoHeader 弹窗的 **「按此环境开链接」**、网页右键菜单 **「用 EgoHeader 当前 Space 环境打开链接」**，或 Agent 的 `open` 命令——EgoHeader 会先创建 `about:blank` 占位页，确认 DNR 会话规则已安装并覆盖该标签与主文档 URL 后再发起导航；未覆盖时会安全停在空白页，绝不向后端发出漏带头的请求。

---

## 二、3 分钟快速安装

### 1. 构建扩展包

需要 Node.js `>= 20` 与 `pnpm`：

```bash
git clone git@github.com:Julian0197/ego-header.git
cd ego-header
pnpm install
pnpm run build
```

构建完成后会在项目根目录下生成 `dist/`（含固定扩展 ID `mlgekgcdlfajhigfbmknaopcabeohnka`，方便后续本机 CLI / MCP 桥接零配置配对）。

### 2. 加载到 Ego Lite（或 Chrome）

1. 在地址栏打开 `chrome://extensions`；
2. 开启右上角 **「开发者模式」**；
3. 点击 **「加载已解压的扩展程序」**，选择 `ego-header/dist` 目录；
4. 点击地址栏右侧拼图图标，将 **EgoHeader** 固定（Pin）到工具栏，即可随时看到当前 Space 的彩色泳道短标。

> **首次使用小贴士**：为避免误给全站或第三方 CDN 加自定义头引发跨域 CORS 报错，内置的 `PPE · A` / `PPE · B` 预设默认**未填目标域名**。选中预设后，点一下 **「嗅探当前页域名」** 勾选当前业务和 API 域名（或手动输入主域如 `example.test`）即可立即生效，随后点「存为预设」即可长期复用。

---

## 三、插件使用指南（配截图）

EgoHeader 坚持**轻量、贴合人的直觉**：去掉繁琐的草稿提交仪式，所有勾选与编辑短防抖**自动实时生效**，随时可点 **`↶ 撤销`**。

### 1. 日常弹窗（Popup）—— 80% 操作一步到位

点击工具栏图标即可打开紧凑弹窗：
- **给 Space 起名**：点击左上角 Space 名称（如 `结算联调 A`）即可行内重命名，多个 Space 一目了然；如果开了多个 Space，还能通过下拉框快速切看其他 Space。
- **横向快切泳道**：点击顶部胶囊（`关闭` / `PPE · 结算 A` / `PPE · 回归 B` / `Canary · 灰度`）即时切换，同时工具栏图标自动切换对应颜色的短标 Badge。
- **行内编辑 + 批量粘贴**：支持直接改 Key/Value、单行勾选开关、删除，以及按 `Name: Value` 多行批量粘贴。
- **一键嗅探当前页域名**：点击 **「嗅探当前页域名」** 自动列出当前标签页实际访问过的页面域与 BFF/API 域，点选即加入生效范围，免去手敲一堆网关域名的麻烦。
- **刷新与受控打开**：改完泳道后，右下角按钮会高亮提示 **`刷新当前页生效`**（不强制自动刷新丢表单）；左下角 **`按此环境开链接`** 走受控打开流程，保证首屏 HTML 请求 100% 命中。

### 2. 完整工作台（Dashboard）—— 统一管理多 Space 与泳道预设

点击弹窗右上角 `↗` 进入完整工作台：

![EgoHeader 完整工作台 · Headers 管理](docs/images/dashboard-headers.png)

- **左侧栏**：实时列出当前浏览器所有打开的 **Spaces**（带泳道颜色圆点、标签数、是否已授权给 Agent 的机器人徽标）与本地 **泳道预设**，底部实时显示本机 Agent 桥接在线状态。
- **右侧 Headers 视图**：支持 `SET` / `DEL` 操作切换、自定义颜色与预设另存/覆盖、敏感头（如 `Authorization` / `Cookie`）默认密码态打码显示并在全站生效时给出安全提醒，底部常驻受控打开输入框。

### 3. 站点数据排查（Cookies / LocalStorage / SessionStorage）

无论在弹窗切到 **`站点数据`**，还是在工作台打开完整的站点数据面板，都可以快速排查登录态、灰度开关与页面缓存：

![EgoHeader 站点数据管理 · LocalStorage 与 JSON 格式化](docs/images/dashboard-site-data.png)

- **清晰标出存储隔离边界**：
  - `Cookies` 与 `Local` 顶部明确提示 **「同 Profile 跨 Space 共享」**，避免改完误以为只影响了单个 Space。
  - `Session` 顶部提示 **「仅当前标签页隔离」**，并支持通过顶部下拉框精准选择当前 Space 内的任意一个标签页。
- **开发友好详情器**：选中任意条目即可在右侧直接编辑原文、一键切换 **JSON 格式化** 或 **JWT 解码**、复制值或单项删除；`HttpOnly` 与凭据类键名默认打码，点击眼睛图标可显式查看与清理。
- **跨 Space / 跨标签差异对比**：点击右上角 **「对比其他 Space / 标签」**，直接列出两页的差异项（例如排查“为什么 Space A 有新面板、Space B 没有”）。

---

## 四、让 AI Agent 直接使用 EgoHeader（MCP & CLI）

你可以直接用自然语言让 **Codex / Claude Code / Antigravity / Cursor** 帮你切泳道、受控打开测试页、检查状态或撤销变更，例如：

> 「帮我看下现在有哪些已授权的 Space，把 `结算联调 A` 的 `x-tt-env` 改成 `ppe_settle_fix`，然后在这个 Space 受控打开 `https://finance.example.test/settlement` 验证一下，其他 Space 保持不变。」

![EgoHeader Agent 授权与操作审计](docs/images/dashboard-agent.png)

### 第一步：注册本机桥接（只需执行一次）

在 `ego-header` 目录运行：

```bash
pnpm run install:native
```

脚本会自动创建带绝对 Node 路径的启动器，并将 `com.egoheader.bridge.json` 注册到 `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/`（已实测 macOS 上日常版 **Ego Lite** 与 **Google Chrome** 共用此目录；测试版浏览器若使用独立目录需单独拷贝 Manifest）。

### 第二步：在扩展中开启会话授权

1. 打开 EgoHeader 完整工作台 → 切到 **`Agent`** 标签页；
2. 打开 **「本机桥接总开关」**（连接成功后状态变为绿色 `桥接已连接`）；
3. 勾选允许 Agent 操作的 **在线 Spaces**，并确认 **Header 白名单**（默认预填 `x-use-ppe`、`x-tt-env`、`x-canary`、`x-tt-stress`）。

### 第三步：接入 MCP（推荐）或直接用 CLI

#### 方式 A：接入 MCP Server

运行下方命令打印适配当前本机路径的 MCP 配置：

```bash
node native/bin/ego-header.mjs mcp-config
```

将输出的 JSON 粘贴到你的 AI 客户端（Codex / Claude Code / Cursor / Antigravity）MCP 配置中，即可直接获得 8 个工具：

| MCP 工具名 | 用途 | 关键参数 |
| --- | --- | --- |
| `ego_header_spaces` | 列出所有已授权的在线 Space、当前头与可用预设 | `instancePid?` |
| `ego_header_get` | 查看指定 Space 的配置、版本号 `revision` 与规则状态 | `space?`, `instancePid?` |
| `ego_header_use` | 切换泳道预设，或传 `"off"` 解除绑定 | `preset`, `space?`, `expectedRev?`, `instancePid?` |
| `ego_header_set` | 设置一个或多个白名单小流量头（可选更新域名） | `headers`, `space?`, `domains?`, `expectedRev?`, `instancePid?` |
| `ego_header_unset` | 移除一个或多个白名单请求头 | `names`, `space?`, `expectedRev?`, `instancePid?` |
| `ego_header_open` | 先装规则并验证覆盖，再在指定 Space 受控打开 URL | `url`, `space?`, `active?`, `instancePid?` |
| `ego_header_undo` | 撤销指定 Space 最新的 Agent 变更 | `space?`, `undoId?`, `instancePid?` |
| `ego_header_site_summary` | 获取脱敏后的站点数据元数据摘要（不含 Cookie/Storage 明文） | `space?`, `tabId?`, `instancePid?` |

#### 方式 B：使用 CLI（脚本 / 终端直接调用）

```bash
# 1. 列出在线且已授权的 Spaces（输出格式含 [PID/windowId]，方便多浏览器并发时精确定位）
node native/bin/ego-header.mjs spaces

# 2. 切换预设或修改单个小流量头
node native/bin/ego-header.mjs use --space "结算联调 A" "PPE · 回归 B"
node native/bin/ego-header.mjs set --space "结算联调 A" x-use-ppe=1 x-tt-env=ppe_settle_fix --domain finance.example.test

# 3. 从项目里的声明式 JSON 文件应用配置
node native/bin/ego-header.mjs apply-file --space "结算联调 A" ./egoheader.json

# 4. 受控打开验证页（先校验规则覆盖再导航）
node native/bin/ego-header.mjs open --space "结算联调 A" https://finance.example.test/settlement

# 5. 查看脱敏站点摘要 / 撤销最近一次 Agent 修改
node native/bin/ego-header.mjs site --space "结算联调 A"
node native/bin/ego-header.mjs undo --space "结算联调 A"

# 6. 同时打开 Ego Lite 与 Chrome 存在同名 Space 时，用 spaces 返回的 PID 精确路由
node native/bin/ego-header.mjs get --instance 12345 --space 56789
```

> 可在 `ego-header` 目录执行 `pnpm link --global` 将 `ego-header`（简写 `egoh`）加入全局命令，之后可直接运行 `egoh spaces`。

### AI 安全护栏（默认开启，后台强制校验）

- **会话级授权**：桥接总开关与已授权 Space 仅对**当前浏览器会话**有效，重启浏览器后自动关闭，防止长期静默越权。
- **严格白名单**：Header 白名单为空时拒绝所有写入；`Authorization`、`Cookie`、含 `token`/`secret` 等敏感头永久禁止 Agent 读写；且 Agent 不能间接修改或影响非白名单头及其生效范围。
- **防误覆盖与可追溯**：支持 `--rev` / `expectedRev` 乐观锁；所有 Agent 变更均写入「最近操作记录」，可随时在 UI 一键撤销，Agent 侧也只能撤销最新的 Agent 修改（不会误撤人类操作）。
- **零凭据泄漏**：`site.summary` 仅返回 Cookie 数量/会话属性与 Storage 键名大小等元数据，`headers.get` 仅展示白名单内的非敏感值，Cookie 与 Token 明文不会进入模型上下文。

---

## 五、从 ModHeader / OpenModHeader 迁移配置

在完整工作台左侧 **「泳道预设」** 标题右侧点击上传图标 `↑`，即可导入以下格式的 JSON 并先展示**导入预览与兼容性提示**：

- **EgoHeader v1**（原生导出格式，或单文件声明式 JSON，含 `origins` / `domains` 与 `requestHeaders`）
- **ModHeader V3** 导出的配置 JSON
- **OpenModHeader v3** 导出的配置 JSON

> **导入说明**：导入只会生成本地预设，不会自动绑定到任何 Space；不支持的条件（如排除过滤器、固定标签过滤、响应头、任意正则）会自动跳过并在预览区提示；含 `DEL` 删除操作的预设不能导出回 ModHeader V3。导出的文件包含原始头值，请勿将含个人凭据的导出文件提交到公开仓库。

---

## 六、常见问题与已知边界（FAQ）

<details>
<summary><strong>1. 为什么不建议默认勾选「全部站点」，而推荐按域名过滤？</strong></summary>

给页面注入自定义请求头（如 `x-tt-env`、`x-use-ppe`）时，跨域 XHR/fetch 会触发浏览器发送 **`OPTIONS` CORS 预检请求**。如果全站生效，页面加载第三方 CDN 或外部统计接口时，对方服务器通常不会在 `Access-Control-Allow-Headers` 中放行这些自定义头，导致请求直接报 CORS 错误。使用弹窗里的 **「嗅探当前页域名」** 只勾选自家业务和网关域名是最稳的做法。
</details>

<details>
<summary><strong>2. 为什么切了泳道后，页面里个别资源还是旧环境的？</strong></summary>

DNR 会话规则只作用于**发往网络且归属到标签页**的 HTTP(S) 请求。以下两种情况可能不受 Header 规则影响：
1. **浏览器强缓存 / 协商缓存**：如果服务端未在响应头声明 `Vary: x-tt-env`，浏览器可能直接复用另一泳道缓存的响应（在 DevTools 勾选 Disable cache 或硬刷新 `Cmd+Shift+R` 即可验证）。
2. **站点 Service Worker 代发的后台请求**：无标签归属（`tabId = -1`）的请求无法按 Space 分流。
</details>

<details>
<summary><strong>3. 浏览器重启后，我的配置还在吗？</strong></summary>

- **泳道预设**保存在 `chrome.storage.local`，重启浏览器后**永久保留**。
- **Space 绑定与 Agent 会话授权**保存在 `chrome.storage.session`，因为 Chromium 的 `windowId` 仅在单次会话内有效，重启后需要在各 Space 重新点选一次预设（并按需重新开启 Agent 授权）。
</details>

---

## 七、本地开发与测试

```bash
pnpm run dev        # 监听模式实时构建 dist/
pnpm run typecheck  # TypeScript 严格类型检查
pnpm run test       # Vitest 单元测试 + Native Bridge / MCP 集成测试
pnpm run check      # 全量检查（typecheck + test + build）
```

## License

MIT
