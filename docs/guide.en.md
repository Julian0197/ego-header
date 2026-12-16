# EgoHeader guide

[Home](../README.md) · [简体中文](guide.zh-CN.md) · [Agent CLI](cli.md)

## Quick start

[Install the extension](../README.md). A **Space** is a regular browser window. Its tabs share a set of header rules. Open the same URL in a second window to compare two environments side by side. The Chinese labels below match the controls in the extension.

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

## Header groups

Use the pencil next to the window name to set an alias. The editor suggests recent aliases and values for non-sensitive headers. Sensitive values stay out of autocomplete history.

| Goal | In the popup |
| --- | --- |
| Disable one header | Uncheck its row to keep the name and value. |
| Start with a blank group | Click **＋** or **新建组 → 创建并切换**. The window keeps its pause state. Headers, filters, and CSP start empty. |
| Switch environments | Pick a group from the dropdown. Switching back restores this window’s edits for the session. |
| Reuse a group | Click **保存为组** (save as group) in the default group. For a named group, use **保存修改** to update it or save a copy. |
| Undo the last change | Click **↶**. The label **撤销 Agent 修改** identifies a change made by an agent. |

> [!IMPORTANT]
> Saved groups include unchecked rows, response headers, and filters. **Sensitive values are stored locally in plain text.** Save changes before restarting the browser or reloading the extension. Then select the group again, restore the window alias, and lock any windows you want to keep off limits to agents.

## Filters and new tabs

From **Headers**, click **↗** to open the window overview. It shows header names only. A strikethrough marks an unchecked row. Click a window name to edit it, then choose `SET` to set a header or `DEL` to remove it. With the helper connected, the dashboard uses **全部 Space** in Ego Lite and **全部窗口** in Chrome. You can switch labels at the bottom left.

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

![Editing headers and switching groups in the dashboard](images/dashboard-headers.png)

</details>

<details>
<summary><strong>How can I apply headers to the first request in a new tab?</strong></summary>

Right-click a link and choose **用 EgoHeader 带规则打开链接**, or use **带规则开新页** at the bottom of **Headers** in the dashboard. Both check that the main document’s `GET` request matches before navigating. For `POST`-only or Fetch/XHR-only rules, trigger the API call from the page.

- On eligible top-level HTTP(S) pages, EgoHeader can handle ordinary `target="_blank"` links, ⌘/Ctrl-clicks, and middle-clicks. It creates a blank tab in the same window and installs rules before navigating. Excluded URLs open normally. Installation failure stops navigation. The new tab may omit the original `Referer`.
- The browser or page handles downloads, script-intercepted clicks, links that require `opener`, paused rules, and rules limited to existing tabs.
- EgoHeader syncs new ⌘/Ctrl + T tabs as early as possible. Navigation from `window.open()`, browser menus, or external apps can still start before rules are installed.

</details>

## Import and export

Click **导入** (import) in the popup or dashboard. Select a JSON file or paste its contents, then click **预览** (preview). Check group names, enabled counts, scope, and compatibility warnings. Confirming adds local groups and leaves the current window unchanged.

| Format | What carries over |
| --- | --- |
| EgoHeader v1 / v2 | Request headers and domains. v2 also includes advanced filters and response rules. |
| ModHeader V3 | Request headers, compatible filters, domain-scoped response headers, and CSP. |
| OpenModHeader v3 | Request headers and compatible filters. |

The importer skips cookie-specific rules and redirects. It may skip an entire group if it cannot preserve a filter’s behavior. Export one or all groups from the dashboard. Groups with advanced filters or response headers require the EgoHeader format. **Exports contain plain-text values. Remove secrets before sharing.**

## Site data

**Header rules are window-specific. Login state can span windows.** Check what an edit affects within the same browser profile.

| Data | Scope of an edit |
| --- | --- |
| Cookies | Windows sharing that cookie. Deleting a login cookie can sign you out in several windows. |
| `localStorage` | All pages with the same origin, including those in other windows. |
| `sessionStorage` | The selected tab and origin. |

Open **站点数据** (site data). Select **只看临时 Cookie** to list session cookies without a fixed expiration. In the dashboard, select a tab to edit, copy, or delete an item, format JSON, decode a JWT, or compare values with **对比其他 Space / 标签**. Sensitive values are masked by default.

<details>
<summary>View the cookie filter and storage editor</summary>

<p align="center"><img src="images/popup-site-data.png" width="480" alt="Filtering for session cookies in the popup" /></p>

![Inspecting a JSON feature flag in localStorage](images/dashboard-site-data.png)

</details>

## AI agents

After [setting up the CLI](cli.md) on macOS, try this prompt.

> In the Space named “结算联调”, set `x-tt-env=ppe_settle_fix`. Keep the current filters and verify how many tabs the rule covers.

Agents can read and write non-sensitive request headers in unlocked windows by default. Turn off **允许 Agent** in the overview to lock a window. The overview shows up to 20 recent actions. Use **↶** to undo the latest eligible change.

## Troubleshooting

A **colored short name** on the toolbar means the rule covers the tab. `||` means paused. `!` means the window has a configuration but the tab is outside its coverage. A badge alone cannot confirm how a request was routed.

1. **Still seeing the old environment?** Check enabled rows, the window toggle, and the API hostname. Use [`egoh explain`](cli.md) to check methods, resource types, and exclusions locally.
2. **CORS preflight failing?** Pause and reload, then restrict **Filter** to the hosts that need the headers to avoid sending them to third parties.
3. **Rules installed but results unexpected?** Enable **Disable cache** in DevTools, reload, and check the outgoing headers in Network. Confirm routing in server logs. Background requests with no tab (`tabId = -1`) are outside window rules.

## Development

**How does isolation work?** The background worker tracks tabs by `windowId` as they open, close, or move. The compiler binds each `declarativeNetRequest` session rule to a nonempty `condition.tabIds` list. It skips rules with no eligible tabs to prevent them from becoming global.

[Popup](../src/ui/popup/) · [Dashboard](../src/ui/dashboard/) · [State](../src/background/state.ts) · [Worker](../src/background/index.ts) · [Compiler](../src/shared/compiler.ts) · [Native bridge](../src/background/native-bridge.ts) · [Policy](../src/background/policy.ts)

`pnpm run dev` watches and rebuilds `dist/`. `pnpm run check` runs type checking, tests, and the production build.
