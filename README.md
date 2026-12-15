<div align="center">
  <img src="public/icons/icon-128.png" width="72" height="72" alt="EgoHeader" />
  <h1>EgoHeader</h1>
  <p><strong>ModHeader for Ego Lite &amp; Chrome</strong></p>
  <p>按窗口设置请求头，在同一站点对比不同环境的响应和站点数据。<br />
  Set headers per window and compare responses and site data across environments.</p>
  <p>
    <a href="#快速开始"><strong>简体中文</strong></a> ·
    <a href="#quick-start"><strong>English</strong></a> ·
    <a href="#cli--mcp">CLI &amp; MCP</a> ·
    <a href="#development">开发 / Development</a>
  </p>
</div>

![四个窗口的规则组、请求头和启用状态 / Groups, headers and status across four windows](docs/images/dashboard-overview.png)

<p align="center"><sub>Ego Lite · v0.2.0 · 演示数据 / Sample data</sub></p>

## 快速开始

[规则组](#配置请求头与多组管理) · [过滤与新标签页](#过滤请求与总览) · [导入导出](#配置迁移) · [站点数据](#站点数据) · [Agent](#接入-ai-agent) · [排查问题](#排查问题) · [English ↓](#quick-start)

EgoHeader 把一个普通浏览器窗口称为一个 **Space**。同一窗口里的标签页共用一套请求头规则。你可以在另一个窗口打开相同网址，对照两个环境的响应。

### 1. 构建并加载扩展

准备 **Node.js 22+** 和 **pnpm 10+**。只用浏览器界面时，无需安装本机助手。

```bash
git clone https://github.com/Julian0197/ego-header.git
cd ego-header
pnpm install --frozen-lockfile
pnpm run build
```

1. 在 Ego Lite 或 Chrome 打开 `chrome://extensions`，开启**开发者模式**。
2. 点**加载已解压的扩展程序**，选择 `ego-header/dist/`，再将 **EgoHeader** 固定到工具栏。

两个浏览器可以加载同一份 `dist/`，各自保存配置。扩展 ID 为 `mlgekgcdlfajhigfbmknaopcabeohnka`。

### 2. 添加第一条请求头

> [!WARNING]
> 手动新建的规则默认覆盖当前窗口的所有网站，包括第三方资源。建议先限定域名，再填写请求头。未限定域名时，新增的敏感头默认不勾选。

1. 打开测试页面，点击工具栏的 **EgoHeader**。在 **Filter** 中输入目标主机名并按回车。如果页面和 API 分属不同域名，记得添加实际接收请求的 API 域名。
2. 点**添加 Header** 逐条填写，或点**批量粘贴**，粘贴下面两行。将示例值换成自己的测试环境后，点**解析并添加**。

   ```text
   x-use-ppe: 1
   x-tt-env: ppe_settle_a
   ```

3. 勾选需要的行，打开**启用 Header**，点**刷新当前页**。在开发者工具的 **Network → 目标请求 → Request Headers** 中核对这两个值。
4. 想看原始请求时，关闭**启用 Header** 再刷新。所有输入、勾选和过滤条件都会保留。

<p align="center">
  <img src="docs/images/popup-headers.png" width="520" alt="结算联调窗口启用两条请求头，保留未勾选的 x-canary" />
  <br /><sub>左上角的「结算联调」是窗口别名，右侧的「联调组」是可复用的规则组。</sub>
</p>

### 配置请求头与多组管理

点窗口名旁的铅笔设置别名。常用别名和非敏感请求头的历史值可在下次输入时选用。敏感头的值不会进入补全历史。

| 想做什么 | 在弹窗中操作 |
| --- | --- |
| 暂停一条规则 | 取消该行勾选，保留名称和值。 |
| 从空白开始 | 点组名旁的 **＋** 或**新建组 → 创建并切换**。新组沿用窗口的暂停状态，Header、Filter 和 CSP 从空白开始。 |
| 临时切换环境 | 在组名下拉框中切换。切回时会恢复该窗口本次会话里的修改。 |
| 跨窗口复用 | 默认组点**保存为组**。已命名的组点**保存修改**，选择更新当前组或另存。 |
| 撤销上一步 | 点 **↶**。如果上一步由 Agent 操作，按钮会显示**撤销 Agent 修改**。 |

> [!IMPORTANT]
> 保存的组包含未勾选行、响应头和过滤条件，**敏感值也会以明文保存在本机**。重启浏览器或重载扩展前先保存要复用的修改。之后需重新选组、设置窗口别名并按需授权 Agent。

### 过滤请求与总览

在 **Headers** 页点 **↗** 打开[窗口总览](#egoheader)。总览只列头名，划线表示未勾选。点窗口名即可编辑，用 `SET` 设置请求头，用 `DEL` 移除请求头。连接本机助手后，管理页会显示「全部 Space」或「全部窗口」，也可在左下角手动切换称呼。

要让联调头只发给 `api.example.test` 下路径包含 `/api/` 的 `POST` 请求，在 **Filter** 中添加以下三项。

| 条件 | 填写内容 |
| --- | --- |
| 域名过滤 | `api.example.test` |
| 包含 → URL 通配符 | `*/api/*` |
| 包含 → 请求方法 | `POST` |

不同类型的条件要同时满足，同类包含条件满足任意一个即可。**排除条件优先**。

如果弹窗提示「当前全部站点生效」，点旁边的按钮（如 **仅限 api.example.test**）可将范围缩小到当前主机及其子域。也可以用**嗅探当前页域名**选择页面实际请求过的主机。

<details>
<summary><strong>高级过滤、响应头与 CSP</strong></summary>

- 支持 RE2 正则、资源类型和标签页 ID。搭配 URL 包含条件时，域名框只填主机名，把端口和路径写进 URL 条件。标签页 ID 只在当前会话有效，保存为组前需移除。
- 设置或移除响应头之前，先在 **Filter** 中指定域名。覆盖 CSP 时每行写一条指令，点**应用 CSP** 后刷新。测试结束后点**恢复站点策略**。仅在自己可控的测试站点使用。

![在管理页编辑请求头、切换组或暂停窗口](docs/images/dashboard-headers.png)

</details>

<details>
<summary><strong>怎样确保新标签页的首次请求带上 Header？</strong></summary>

右键链接选**用 EgoHeader 带规则打开链接**，或在管理页 **Headers** 底部选**带规则开新页**。这两个入口会先检查主文档的 `GET` 请求是否匹配，再导航。只匹配 `POST` 或 Fetch/XHR 的规则可直接在页面中触发接口测试。

- 对支持扩展的 HTTP(S) 顶层页面，普通链接的 `target="_blank"`、⌘/Ctrl + 单击或中键单击可触发代开。扩展在原窗口创建空白标签，安装规则后再导航。被排除的网址照常打开，规则安装失败则停止导航。代开的页面可能缺少原页 `Referer`。
- 暂停规则、限定已有标签、下载、脚本拦截或需要保留 `opener` 时，由页面或浏览器处理。
- 用 ⌘/Ctrl + T 新建标签时，扩展会尽早同步规则。`window.open()`、浏览器菜单和外部应用打开的网址仍可能在规则安装前发出首次请求。

</details>

### 配置迁移

在弹窗或管理页点**导入**，选 JSON 文件或粘贴内容，再点**预览**。核对组名、勾选数、过滤范围和兼容性提示后确认。导入只新增本地组，当前窗口继续使用原配置。

| 格式 | 可导入内容 |
| --- | --- |
| EgoHeader v1 / v2 | 请求头和域名。v2 还包括高级过滤和响应规则。 |
| ModHeader V3 | 请求头、可转换的过滤条件、限定域名的响应头和 CSP。 |
| OpenModHeader v3 | 请求头和可转换的过滤条件。 |

导入会跳过 Cookie 专项规则和 URL 重定向。过滤条件无法等价转换时，整组可能被跳过。管理页可导出单组或全部组，含高级过滤或响应头的组仅支持 EgoHeader 格式。**导出文件含明文值，分享前请移除敏感信息。**

### 站点数据

**请求头按窗口隔离，登录态仍可能共享。** 在同一浏览器配置文件中，编辑前先确认影响范围。

| 数据 | 修改会影响谁 |
| --- | --- |
| Cookies | 共享该 Cookie 的其他窗口。删除登录 Cookie 可能让多个窗口一起退出登录。 |
| `localStorage` | 同源的所有页面，包括其他窗口中的页面。 |
| `sessionStorage` | 所选标签页中对应源的页面。 |

弹窗里的**只看临时 Cookie** 可筛出没有固定过期时间的会话 Cookie。在管理页选择标签页后，可编辑、复制、删除单项，格式化 JSON，解码 JWT，或点**对比其他 Space / 标签**查看差异。敏感值默认打码。

<details>
<summary>查看 Cookie 筛选和存储编辑界面</summary>

<p align="center"><img src="docs/images/popup-site-data.png" width="480" alt="弹窗中的临时 Cookie 筛选" /></p>

![在管理页检查 localStorage 中的 JSON 功能开关](docs/images/dashboard-site-data.png)

</details>

### 接入 AI Agent

扩展安装后，可在 macOS 上使用 [EgoHeader Skill](skills/ego-header/SKILL.md) 和 `egoh`，也可以接入 [MCP 客户端](#cli--mcp)。

1. 在仓库根目录运行 `pnpm run setup`。它会注册当前用户的 Native Messaging Host，在 `~/.local/bin/` 安装 `ego-header` 和 `egoh`，并将 Skill 链接到 `~/.agents/skills/ego-header` 和 `~/.claude/skills/ego-header`。这些链接依赖当前仓库路径，请保留该目录。
2. 扩展加载或重载后会自动连接本机助手，并**默认允许 Agent 直接操作所有未锁定的 Space/窗口**（包括 Agent 新建的 Ego Lite Task Space），无需逐个点击授权。如需保护某个窗口，可在弹窗顶部点机器人按钮或在总览关闭该窗口的**允许 Agent**开关将其锁定。
3. 运行 `egoh doctor --json`。`installed` 表示安装完整，`ready` 表示已有在线可用窗口。用 `egoh spaces --brief --json` 核对窗口。找不到命令时可直接运行 `~/.local/bin/egoh`，或将 `~/.local/bin` 加入 `PATH`。

**试着对 Agent 说**

> 列出已授权的 Space、当前组、勾选的头名和覆盖标签数。隐藏值，先不要修改。

> 在「结算联调」里把 `x-use-ppe=1` 和 `x-tt-env=ppe_settle_fix` 一起改好，保留 Filter，改完读回确认。

> 检查「结算联调」为什么没命中 `POST https://api.example.test/api/order`，然后暂停该窗口并保留输入。

**权限范围**　扩展默认免授权直连所有未锁定窗口（可按需在本次会话中锁定单个窗口）。总览的**Agent 可读写的请求头**会持久保存，影响该浏览器配置文件下所有可用窗口。可在此添加 `x-fe-env` 等非敏感头。[下方参考](#cli--mcp)列出了默认白名单。Agent 看不到 Cookie、Authorization 等敏感值，也不能修改响应头、CSP 或受保护规则的范围。

<details>
<summary>查看授权界面与操作记录</summary>

总览底部最多显示最近 20 条 Agent 操作。可以在弹窗或总览撤销最近一次可撤销的修改。

![为资金窗口授权，并展开 Agent 可读写的请求头](docs/images/dashboard-agent.png)

</details>

### 排查问题

工具栏的**彩色短名**表示规则已覆盖当前标签，`||` 表示已暂停，`!` 表示已有配置但未覆盖当前标签。角标只能说明标签覆盖情况。

1. **页面仍走旧环境**　检查行勾选、窗口开关与 API 域名。已授权的窗口可用 [`egoh explain`](#cli--mcp) 在本地核对请求方法、资源类型和排除条件。
2. **出现 CORS 预检失败**　先暂停并刷新，再用 **Filter** 将请求头限制到需要的主机，避免发给第三方。
3. **规则已安装但结果不符**　在 DevTools 打开 **Disable cache** 后刷新，查看 Network 中实际发出的请求头，并结合服务端日志确认路由。无标签归属的后台请求（`tabId = -1`）不会应用窗口规则。

[回到顶部 ↑](#egoheader) · [架构与开发](#development)

---

## Quick start

[Groups](#header-groups) · [Filters & new tabs](#filters-and-new-tabs) · [Import & export](#import-and-export) · [Site data](#site-data) · [Agents](#ai-agents) · [Troubleshooting](#troubleshooting) · [简体中文 ↑](#快速开始)

A **Space** is a regular browser window. Its tabs share a set of header rules. Open the same URL in a second window to compare two environments side by side. The Chinese labels below match the controls in the extension.

### 1. Build and load the extension

Use **Node.js 22+** and **pnpm 10+**. The browser UI works without the native helper.

```bash
git clone https://github.com/Julian0197/ego-header.git
cd ego-header
pnpm install --frozen-lockfile
pnpm run build
```

1. Open `chrome://extensions` in Ego Lite or Chrome and turn on **Developer mode**.
2. Click **Load unpacked**, select `ego-header/dist/`, then pin **EgoHeader** to the toolbar.

Both browsers can load the same `dist/` directory. Each keeps its own settings. The extension ID is `mlgekgcdlfajhigfbmknaopcabeohnka`.

### 2. Add your first header

> [!WARNING]
> New manual rules apply to every site in the window by default, including third-party resources. Set the domain first. New sensitive headers start unchecked when no domain is set.

1. Open your test page and click **EgoHeader**. Under **Filter**, enter the target hostname and press Enter. If the API runs on a different host, include the host that receives the request.
2. Add one header at a time with **添加 Header**, or click **批量粘贴** (bulk paste) and paste both lines. Replace the sample values with those for your test environment, then click **解析并添加** (parse and add).

   ```text
   x-use-ppe: 1
   x-tt-env: ppe_settle_a
   ```

3. Check the rows, turn on **启用 Header** (enable headers), and click **刷新当前页** (reload). In DevTools, open **Network**, select the request, and verify both values under **Request Headers**.
4. To compare the original request, turn off **启用 Header** and reload. The window keeps its values, checkboxes, and filters.

<p align="center">
  <img src="docs/images/popup-headers.png" width="520" alt="Two enabled headers and an unchecked x-canary row in the popup" />
  <br /><sub>Top left, 结算联调 is the window alias. On the right, 联调组 is the reusable group.</sub>
</p>

### Header groups

Use the pencil next to the window name to set an alias. The editor suggests recent aliases and values for non-sensitive headers. Sensitive values stay out of autocomplete history.

| Goal | In the popup |
| --- | --- |
| Disable one header | Uncheck its row to keep the name and value. |
| Start with a blank group | Click **＋** or **新建组 → 创建并切换**. The window keeps its pause state. Headers, filters, and CSP start empty. |
| Switch environments | Pick a group from the dropdown. Switching back restores this window’s edits for the session. |
| Reuse a group | Click **保存为组** (save as group) in the default group. For a named group, use **保存修改** to update it or save a copy. |
| Undo the last change | Click **↶**. The label **撤销 Agent 修改** identifies a change made by an agent. |

> [!IMPORTANT]
> Saved groups include unchecked rows, response headers, and filters. **Sensitive values are stored locally in plain text.** Save changes before restarting the browser or reloading the extension. Then select the group again, restore the window alias, and grant agent access as needed.

### Filters and new tabs

From **Headers**, click **↗** to open the [window overview](#egoheader). It shows header names only. A strikethrough marks an unchecked row. Click a window name to edit it, then choose `SET` to set a header or `DEL` to remove it. With the helper connected, the dashboard uses **全部 Space** in Ego Lite and **全部窗口** in Chrome. You can switch labels at the bottom left.

To match `POST` requests to `api.example.test` with `/api/` in the path, combine these three conditions in **Filter**.

| Condition | Value |
| --- | --- |
| Hostname | `api.example.test` |
| Include → URL wildcard | `*/api/*` |
| Include → Request method | `POST` |

A request must match every condition type. Within one type, any included value can match. **Exclusions take priority.** When all sites are in scope, click **仅限** followed by the current hostname to restrict the rule to that host and its subdomains. Use **嗅探当前页域名** to pick from hosts the page has contacted.

<details>
<summary><strong>Advanced filters, response headers, and CSP</strong></summary>

- Filters also support RE2 expressions, resource types, and tab IDs. With a URL inclusion rule, put only the hostname in the domain field and match ports and paths in the URL condition. Remove session-specific tab IDs before saving a group.
- Set a target domain in **Filter** before setting or removing response headers. For CSP, enter one directive per line, click **应用 CSP**, and reload. Click **恢复站点策略** to restore the site policy. Use overrides only on test sites you control.

![Editing headers and switching groups in the dashboard](docs/images/dashboard-headers.png)

</details>

<details>
<summary><strong>How can I apply headers to the first request in a new tab?</strong></summary>

Right-click a link and choose **用 EgoHeader 带规则打开链接**, or use **带规则开新页** at the bottom of **Headers** in the dashboard. Both check that the main document’s `GET` request matches before navigating. For `POST`-only or Fetch/XHR-only rules, trigger the API call from the page.

- On eligible top-level HTTP(S) pages, EgoHeader can handle ordinary `target="_blank"` links, ⌘/Ctrl-clicks, and middle-clicks. It creates a blank tab in the same window and installs rules before navigating. Excluded URLs open normally. Installation failure stops navigation. The new tab may omit the original `Referer`.
- The browser or page handles downloads, script-intercepted clicks, links that require `opener`, paused rules, and rules limited to existing tabs.
- EgoHeader syncs new ⌘/Ctrl + T tabs as early as possible. Navigation from `window.open()`, browser menus, or external apps can still start before rules are installed.

</details>

### Import and export

Click **导入** (import) in the popup or dashboard. Select a JSON file or paste its contents, then click **预览** (preview). Check group names, enabled counts, scope, and compatibility warnings. Confirming adds local groups and leaves the current window unchanged.

| Format | What carries over |
| --- | --- |
| EgoHeader v1 / v2 | Request headers and domains. v2 also includes advanced filters and response rules. |
| ModHeader V3 | Request headers, compatible filters, domain-scoped response headers, and CSP. |
| OpenModHeader v3 | Request headers and compatible filters. |

The importer skips cookie-specific rules and redirects. It may skip an entire group if it cannot preserve a filter’s behavior. Export one or all groups from the dashboard. Groups with advanced filters or response headers require the EgoHeader format. **Exports contain plain-text values. Remove secrets before sharing.**

### Site data

**Header rules are window-specific. Login state can span windows.** Check what an edit affects within the same browser profile.

| Data | Scope of an edit |
| --- | --- |
| Cookies | Windows sharing that cookie. Deleting a login cookie can sign you out in several windows. |
| `localStorage` | All pages with the same origin, including those in other windows. |
| `sessionStorage` | The selected tab and origin. |

Open **站点数据** (site data). Select **只看临时 Cookie** to list session cookies without a fixed expiration. In the dashboard, select a tab to edit, copy, or delete an item, format JSON, decode a JWT, or compare values with **对比其他 Space / 标签**. Sensitive values are masked by default.

<details>
<summary>View the cookie filter and storage editor</summary>

<p align="center"><img src="docs/images/popup-site-data.png" width="480" alt="Filtering for session cookies in the popup" /></p>

![Inspecting a JSON feature flag in localStorage](docs/images/dashboard-site-data.png)

</details>

### AI agents

On macOS, install the extension first, then use the [EgoHeader Skill](skills/ego-header/SKILL.md) with `egoh` or connect an [MCP client](#cli--mcp).

1. Run `pnpm run setup` from the repository root. It registers a per-user Native Messaging host, installs `ego-header` and `egoh` in `~/.local/bin/`, and links the skill at `~/.agents/skills/ego-header` and `~/.claude/skills/ego-header`. Keep the checkout in place because the links point to it.
2. Once loaded or reloaded, the extension connects automatically and **allows agents to operate all unlocked windows/Spaces by default** (including newly created Ego Lite Task Spaces) with zero manual grant clicks. To protect a specific window, click the robot button in the popup or toggle off **允许 Agent** in the overview to lock it.
3. Run `egoh doctor --json`. `installed` confirms installation and `ready` means an online window is available. Check the target with `egoh spaces --brief --json`. If the command is missing, use `~/.local/bin/egoh` or add `~/.local/bin` to `PATH`.

**Example prompts**

> List the authorized Spaces, current groups, checked header names, and covered tab counts. Hide the values and leave everything unchanged.

> In the Space named “结算联调”, set `x-use-ppe=1` and `x-tt-env=ppe_settle_fix` together. Keep the filters and read back the result.

> Check why `POST https://api.example.test/api/order` misses the rules in “结算联调”. Then pause that window and keep the inputs.

**Permissions** default to open for unlocked windows (with optional per-window session locking). The header allowlist under **Agent 可读写的请求头** persists across sessions and applies to every unlocked window in the profile. Add non-sensitive names such as `x-fe-env` there. See the [default allowlist](#cli--mcp) below. Agents cannot read sensitive values such as Cookie or Authorization, change response headers or CSP, or change the scope of protected rules.

<details>
<summary>View permissions and activity history</summary>

The overview shows up to 20 recent agent actions. Undo the latest eligible change in the popup or overview.

![Granting access to one window and reviewing the header allowlist](docs/images/dashboard-agent.png)

</details>

### Troubleshooting

A **colored short name** on the toolbar means the rule covers the tab. `||` means paused. `!` means the window has a configuration but the tab is outside its coverage. A badge alone cannot confirm how a request was routed.

1. **Still seeing the old environment?** Check enabled rows, the window toggle, and the API hostname. For an authorized window, use [`egoh explain`](#cli--mcp) to check methods, resource types, and exclusions locally.
2. **CORS preflight failing?** Pause and reload, then restrict **Filter** to the hosts that need the headers to avoid sending them to third parties.
3. **Rules installed but results unexpected?** Enable **Disable cache** in DevTools, reload, and check the outgoing headers in Network. Confirm routing in server logs. Background requests with no tab (`tabId = -1`) are outside window rules.

[Back to top ↑](#egoheader) · [Architecture and development](#development)

---

## CLI & MCP

[中文授权步骤](#接入-ai-agent) · [Setup in English](#ai-agents) · [Skill](skills/ego-header/SKILL.md) · [CLI source](native/bin/ego-header.mjs) · [MCP source](native/lib/mcp.mjs)

**默认白名单 / Default allowlist**　`x-use-ppe` · `x-tt-env` · `x-tt-stress` · `x-canary` · `x-traffic-env`

请勿在白名单头中存放凭据。运行 `egoh skill` 获取当前版本的操作指南，用 `egoh --help` 查看完整命令。

Keep credentials out of allowlisted headers. Run `egoh skill` for the installed agent guide and `egoh --help` for all commands.

### CLI

先查授权窗口。下例用 `12345`、`56789`、`8` 分别代表同一记录的 `instancePid`、`windowId`、`revision`。每次写入前用最新版本号，冲突时重新读取并核对，写入后用 `get` 确认。`explain` 只在本地检查匹配情况，不发送请求。

List authorized windows first. Replace `12345`, `56789`, and `8` with `instancePid`, `windowId`, and `revision` from the same record. Use a fresh revision for each write. Re-read on conflict and verify the result with `get`. `explain` evaluates rules locally without sending a request.

```bash
egoh spaces --brief --json
egoh get --instance 12345 --space 56789
egoh explain --instance 12345 --space 56789 https://api.example.test/api/order --method POST --type xmlhttprequest
egoh set --instance 12345 --space 56789 --rev 8 x-use-ppe=1 x-tt-env=ppe_settle_fix
egoh get --instance 12345 --space 56789
```

<details>
<summary><strong>更多命令 / More commands</strong></summary>

以下示例各自独立。窗口别名须唯一，`REV` 和 `UNDO_ID` 需替换为实际值。

Run these examples independently. Use a unique window alias and replace `REV` and `UNDO_ID` with actual values.

```bash
egoh rename --space "结算联调" --rev REV "1215 工作台修复"
egoh save-group --space "1215 工作台修复" --rev REV "1215 工作台修复"
egoh pause --space "结算联调" --rev REV
egoh resume --space "结算联调" --rev REV
egoh use --space "结算联调" --rev REV "回归组"
egoh open --space "结算联调" --rev REV https://finance.example.test/settlement --active
egoh site --space "结算联调"
egoh undo --space "结算联调" --rev REV --ref UNDO_ID
egoh apply-file --space "结算联调" --rev REV ./egoheader.json
```

| 命令 / Command | 行为 | Behavior |
| --- | --- | --- |
| `set` | 同名时改最后一条勾选行。若都未勾选，启用最后一条。 | Updates the last checked match, or enables the last match if all are unchecked. |
| `set` without `--domain` | 保留已有 Filter。首次由 Agent 配置时默认限定当前网页域名。 | Keeps existing filters. An agent’s first configuration defaults to the current page’s host. |
| `unset` | 删除所有同名白名单行，包括未勾选行。 | Removes all rows for that allowlisted name, including unchecked ones. |
| `pause` / `resume` | 暂停或恢复，保留配置。 | Pauses or resumes without losing inputs. |
| `use` | 传 `默认组` 切回默认组，传 `off` 解除绑定。 | Pass `默认组` for the default group or `off` to unbind. |

</details>

<details>
<summary><strong>Ego Lite Task Space · <code>--ego-space</code></strong></summary>

仅在 `ego-browser` 已控制当前任务的 Task Space 时使用 `task.spaceId`。CLI 通过任务标签核对已授权窗口，不会接管窗口、读取页面内容或自动授权。多实例时加 `--instance`。示例假设 `task.spaceId` 为 `7`，读到的版本号为 `8`。

Use `task.spaceId` only for a Task Space already controlled by `ego-browser`. Its ID differs from the extension’s window ID. The CLI uses task tabs to check authorization without taking control, reading page content, or granting access. Add `--instance` for multiple instances. This example assumes task ID `7` and revision `8`.

```bash
egoh resolve --ego-space 7
egoh get --ego-space 7
egoh set --ego-space 7 --rev 8 x-use-ppe=1 x-tt-env=ppe_example
egoh get --ego-space 7
```

</details>

### MCP

运行 `egoh mcp-config`，将生成的 stdio 配置添加到客户端。只需注册本机桥接时可用 `pnpm run install:native`。先调用 `ego_header_spaces` 并传 `brief: true`。所有写入操作（含 `open` 和 `undo`）都要明确指定非空的 `space`。将 `windowId` 转成字符串传给 `space`，用同一条记录的 `instancePid` 和 `revision` 分别填写 `instancePid` 和 `expectedRev`。

Run `egoh mcp-config` and add the generated stdio configuration to your client. To register just the native host, run `pnpm run install:native`. Start with `ego_header_spaces` and `brief: true`. Every write, including `open` and `undo`, requires a nonempty `space`. Pass the window ID as a string, along with `instancePid` and the latest `revision` as `expectedRev` from the same record.

<details>
<summary><strong>全部 12 个工具 / All 12 tools</strong></summary>

所有工具均可传 `instancePid`，`?` 表示可选。All tools accept `instancePid`. A `?` marks an optional parameter.

| Tool | 用途 / Purpose | 参数 / Parameters |
| --- | --- | --- |
| `ego_header_spaces` | 列出在线可用窗口 / List available windows | `brief?` |
| `ego_header_get` | 读取配置和版本 / Read configuration and revision | `space?` |
| `ego_header_explain` | 本地诊断 / Explain a match locally | `url`, `space?`, `method?`, `resourceType?`, `tabId?` |
| `ego_header_set` | 写入白名单头 / Set allowlisted headers | `space`, `headers`, `domains?`, `expectedRev?` |
| `ego_header_unset` | 移除同名行 / Remove matching rows | `space`, `names`, `expectedRev?` |
| `ego_header_rename` | 重命名 Space / Rename a Space | `space`, `name`, `expectedRev?` |
| `ego_header_save_group` | 保存当前白名单头为分组 / Save allowlisted headers as a group | `space`, `name`, `color?`, `expectedRev?` |
| `ego_header_use` | 切组或解绑 / Switch or unbind a group | `space`, `preset`, `expectedRev?` |
| `ego_header_pause` | 暂停或恢复 / Pause or resume | `space`, `paused`, `expectedRev?` |
| `ego_header_open` | 校验规则后打开页面 / Check rules before navigation | `space`, `url`, `active?`, `expectedRev?` |
| `ego_header_undo` | 撤销最近的 Agent 修改 / Undo the latest agent change | `space`, `undoId?`, `expectedRev?` |
| `ego_header_site_summary` | 仅返回 Cookie 属性与存储键名、大小 / Return cookie metadata, storage keys and sizes only | `space?`, `tabId?` |

</details>

## Development

### 架构 / Architecture

**窗口隔离如何生效？** 后台按 `windowId` 跟踪标签的创建、关闭和跨窗口移动。编译器把当前窗口的有效标签写入每条 `declarativeNetRequest` 会话规则的 `condition.tabIds`。没有符合条件的标签就跳过该规则，避免它作用到其他窗口。

**How does isolation work?** The background worker tracks tabs by `windowId` as they open, close, or move. The compiler binds each `declarativeNetRequest` session rule to a nonempty `condition.tabIds` list. It skips rules with no eligible tabs to prevent them from becoming global.

| 模块 / Module | 职责 / Responsibility |
| --- | --- |
| [Popup](src/ui/popup/) · [Dashboard](src/ui/dashboard/) | 编辑当前窗口和已保存的组 / Edit window settings and saved groups |
| [State](src/background/state.ts) | 会话绑定与本地持久化 / Keep window bindings in session storage and saved groups in local storage |
| [Worker](src/background/index.ts) · [Compiler](src/shared/compiler.ts) | 跟踪标签并更新会话规则 / Track tabs and update browser session rules |
| [Native bridge](src/background/native-bridge.ts) · [Policy](src/background/policy.ts) | 连接本机助手并校验权限 / Connect the native helper and enforce agent permissions |

### 本地验证 / Local checks

| 命令 / Command | 用途 / Purpose |
| --- | --- |
| `pnpm run dev` | 监听并重新构建 `dist/` / Watch and rebuild `dist/` |
| `pnpm run typecheck` | TypeScript 类型检查 / Type checking |
| `pnpm run test` | Vitest 单元测试和 Native、CLI、MCP 集成测试 / Unit and integration tests |
| `pnpm run check` | 类型检查、测试、生产构建 / Type checking, tests, and production build |

## License

MIT

<p align="center"><a href="#egoheader">回到顶部 / Back to top ↑</a></p>
