# EgoHeader

在 **Ego Lite 的每个 Space** 或 **Chrome 的每个窗口** 中独立设置请求头。你可以让两个窗口同时访问同一个网址，一个走联调环境，一个做回归，第三个窗口照常浏览。切换窗口不会改变其他窗口的配置。

[安装](#安装) · [配置请求头](#配置请求头) · [过滤请求](#过滤请求) · [迁移配置](#迁移配置) · [站点数据](#站点数据) · [接入 Agent](#接入-agent) · [排查问题](#排查问题)

<p align="center">
  <img src="docs/images/popup-headers.png" alt="联调组中两条请求头已启用，第三条保留但未勾选" width="48%" align="top" />
  <img src="docs/images/popup-site-data.png" alt="站点数据中的 Cookie 列表和临时 Cookie 筛选" width="48%" align="top" />
</p>

图中是 v0.2.0 在 Ego Lite 中的实际界面，使用演示数据。「结算联调」是窗口别名，「联调组」是用户保存的一组规则。第一次打开时直接添加 Header 就能用。

## 安装

使用 Node.js 22 和 pnpm 10 构建扩展。

```bash
git clone https://github.com/Julian0197/ego-header.git
cd ego-header
pnpm install --frozen-lockfile
pnpm run build
```

1. 在 Ego Lite 或 Chrome 打开 `chrome://extensions`，开启「开发者模式」。
2. 点「加载已解压的扩展程序」，选择刚生成的 `ego-header/dist`。
3. 点地址栏旁的扩展图标，将 EgoHeader 固定到工具栏。两个浏览器可以加载同一个 `dist` 目录，各自保存配置。

扩展 ID 固定为 `mlgekgcdlfajhigfbmknaopcabeohnka`。日常手动使用只需安装扩展。想让 Agent 操作时，再[配置本机桥接](#接入-agent)。

## 配置请求头

打开目标窗口，点工具栏上的 EgoHeader。左上角默认显示 `Space` 和窗口 ID，点铅笔可以改成「结算联调」等名称，并会自动记住常用别名供重开浏览器后一键复用。使用下拉菜单切换要编辑的窗口。

1. 点「添加 Header」，左栏填名称，右栏填值（非敏感请求头会自动提供历史泳道值下拉补全，敏感头不会记录历史）。也可以点「批量粘贴」，每行一条，再点「解析并添加」。
2. 勾选要发送的行，确认右上角「启用 Header」已勾选。修改会自动应用到后续匹配的请求。已打开的页面可点「刷新当前页」重新加载。
3. **取消勾选「启用 Header」可以暂停整个 Space。** 输入内容和每一行的勾选状态都会保留，再次勾选即可恢复。

下面是批量粘贴示例。请换成你的测试环境使用的名称和值。

```text
x-use-ppe: 1
x-tt-env: ppe_settle_a
```

> 手动新建的请求头默认用于该 Space 的所有网站，也可能发往第三方资源域名。如需限制范围，先取消勾选「启用 Header」，配置 [Filter](#过滤请求) 后再启用。不限定域名时，新加的敏感头默认不勾选。

### 怎么记住多组配置

| 想做什么 | 操作 | 保留到什么时候 |
| --- | --- | --- |
| 临时停用某一条 | 取消该行的勾选 | 本次会话保留名称、值和勾选状态 |
| 从空白开始 | 点组名旁的「＋」或下拉菜单中的「新建组」，输入名称后点「创建并切换」。首次使用时直接点「＋ 新建组」 | 新组不复制原组的 Header、Filter 和 CSP，窗口的暂停状态保留 |
| 在同一窗口切换环境 | 用下拉菜单切换默认组和已保存的组 | 切回时能看到该窗口本次会话中的修改 |
| 在别的窗口复用，或重启后继续用 | 默认组点「保存为组」。已命名的组点「保存修改」→「更新当前组」，也可以换个名字另存 | 组名创建后即保存在本机。后续编辑需明确保存才会写入本地组 |
| 改错了 | 点 ↶ 撤销当前窗口的上一步修改 | 仅在有可撤销记录时显示 |

保存的组包含请求头、未勾选的行、响应头和过滤条件。**敏感值也会以明文保存**。重启浏览器或重载扩展前，先保存要复用的修改。之后需要重新选组、设置窗口别名并按需授权 Agent。

## 过滤请求

点弹窗里的 **Filter** 可以限定网站和请求。点 **Headers → ↗** 进入总览，查看当前浏览器的所有窗口、使用的组、Header 名称和生效状态。划线表示该行未勾选。总览不显示具体值。展开左侧已保存的组，可以预览其中的 Header 名称。

管理页会在连接本机助手后识别浏览器。Ego Lite 显示「全部 Space」，Chrome 显示「全部窗口」。也可以在左下角手动切换称呼，选择会保存在当前浏览器。

![Space 总览中的四个窗口和各自的 Header](docs/images/dashboard-overview.png)

点窗口名称进入编辑页。在请求头左侧切换 `SET`（设置）和 `DEL`（移除），或在左侧选择已保存的组。点左侧「全部 Space」或「全部窗口」返回总览。

![在选中的 Space 编辑 Header、暂停或切换组](docs/images/dashboard-headers.png)

- **只发给指定网站**　在「全部站点生效」状态下，弹窗底部提供「仅限当前域」一键收窄按钮，避免误发往第三方域名触发 CORS 预检失败；也可以在 Filter 中输入域名后回车，或点「嗅探当前页域名」选择。页面与接口使用不同域名时，把需要的域名都加上。
- **只匹配部分接口**　例如添加「包含 → URL 通配符 → `*/api/*`」和「包含 → 请求方法 → POST」。两者同时满足才命中。相同类型的包含条件满足任意一个即可，排除条件优先。
- **更多条件**　支持 URL 正则（RE2）、资源类型和指定标签页。使用 URL 包含条件时，域名框只填主机名，端口和路径写入 URL 条件。标签页 ID 只在本次会话有效，保存为组前需移除标签页条件。
- **响应头与 CSP**　先指定目标域名，再设置或移除响应头。CSP 每行填写一条指令，点「应用 CSP」后刷新。要撤销覆盖，点「恢复站点策略」并刷新。只在自己控制的测试站点使用。

### 新标签页如何继承 Header

在已启用规则的 Space 里，直接点网页上新开标签的普通链接，或用 ⌘ / Ctrl 点击、鼠标中键点击。EgoHeader 会在原窗口建一个空白标签，等浏览器装好该窗口的规则再访问网址。匹配 Filter 的首次请求会带上 Header，排除的网址照常打开。整个过程不需要额外按钮，也不会自动刷新。若安装规则失败，会停止这次导航。

这项处理适用于能运行扩展的 HTTP(S) 顶层页面上的普通链接。暂停 Header、限定到已有标签、下载、网页自行处理的点击和需要保留 opener 的链接等，继续由浏览器或网页处理。由扩展代开的新标签可能没有原页面的 Referer。

按 ⌘ / Ctrl + T 新开标签时，扩展会尽早把新标签加入当前 Space。网页脚本调用 `window.open()`、浏览器原生菜单或其他应用直接打开网址时，首次请求仍可能早于规则安装。

如果首次请求必须匹配规则，可右键链接选择「用 EgoHeader 带规则打开链接」，或在管理页 **Headers** 底部使用「带规则开新页」。这两个入口还会检查页面的 GET 请求是否匹配。只匹配 POST 或 Fetch / XHR 的规则不适用于页面本身，这时直接点普通链接测试接口即可。

## 迁移配置

点弹窗的「导入配置」或「导入」，也可以使用管理页左侧的「导入」。选择 JSON 文件，或粘贴 JSON 后点「预览」。核对组名、勾选数量、过滤范围和兼容性提示，再点「确认导入」。**导入只新增本地组，选中后才应用。**

| 来源 | 可迁移内容 |
| --- | --- |
| EgoHeader v1 / v2 | 基础请求头和域名。v2 还包含高级过滤和响应规则 |
| ModHeader V3 | 请求头、可转换的过滤条件，以及限定域名的响应头和 CSP |
| OpenModHeader v3 | 请求头和可转换的过滤条件 |

Cookie 专项规则和 URL 重定向会跳过。无法等价转换的过滤条件可能导致整组跳过，请查看预览提示。管理页可导出单组或全部组。带高级过滤或响应头的组只支持 EgoHeader 格式。导出文件包含原始值，分享前请移除敏感信息。

## 站点数据

**请求头按窗口独立设置，登录状态仍可能共享。** 在同一浏览器用户配置下，修改数据前先确认影响范围。

| 选项 | 修改后谁会受到影响 |
| --- | --- |
| Cookies | 访问同一网站的其他 Space 也可能使用这些 Cookie。删除登录 Cookie 可能让其他窗口一起退出登录 |
| Local | 同源页面共享 `localStorage`。修改功能开关可能影响其他 Space |
| Session | `sessionStorage` 只影响所选标签页中的对应站点 |

「只看临时 Cookie」只筛选列表，显示没有固定过期时间的 Cookie。它们通常随浏览器会话结束而清除，恢复上次会话时也可能一并恢复。

![管理页选择标签页，查看 Local 中的 JSON 功能开关](docs/images/dashboard-site-data.png)

在管理页选择标签页和数据项，可以编辑原文、格式化 JSON、解码 JWT、复制或删除单项。敏感值默认打码。点「对比其他 Space / 标签」可比较两个页面的差异。

## 接入 Agent

默认用 **Skill + CLI**。新会话可以发现简短的 [EgoHeader Skill](skills/ego-header/SKILL.md)，需要操作时再运行 `egoh skill` 获取本机版本的完整指南。已有 MCP 的客户端也可以继续用。

### 连接与授权

以下步骤适用于 macOS 上的 Ego Lite 和 Chrome。先按[安装](#安装)加载扩展，再在仓库根目录运行一次。

```bash
pnpm run setup
```

1. 脚本为当前用户注册 Native Host，安装 `~/.local/bin/ego-header` 和短命令 `egoh`，将仓库中的 Skill 链接到 `~/.agents/skills/ego-header` 和 `~/.claude/skills/ego-header`。保留这个仓库和分支，命令及 Skill 会直接使用这里的代码。脚本不会改 MCP 配置、重载扩展或授权窗口。
2. 点 **Headers → ↗**，在总览中为目标窗口打开「允许 Agent」。第一个授权会自动连接本机助手，最后一个授权撤回后自动断开。两个浏览器需分别授权。
3. 运行 `egoh doctor` 检查安装和连接，运行 `egoh spaces --brief --json` 查看已授权窗口。新开 Codex 或 Claude Code 会话后可直接说下面的示例。如果命令找不到，检查 `~/.local/bin` 是否在 PATH 中，或用 `~/.local/bin/egoh doctor`。

`setup` 可以重复执行。第一次尚未连接浏览器也能安装成功。`doctor --json` 的 `installed` 表示本机安装检查通过，`ready` 另要求至少一个窗口在线且已授权。旧版连接不一定支持新命令，缺少组信息时会提示。升级 Node 后在同一仓库重跑安装，出现同名文件冲突时先核对路径。

如需让 Agent 操作 `x-fe-env` 等自定义头，展开「Agent 可读写的请求头」。这里会汇总当前配置、窗口保留的其他组和已保存组中的非敏感请求头。勾选只改变 Agent 读写权限，适用于本浏览器配置下的全部已授权窗口。

![在总览中给资金窗口授权，展开可读写的请求头](docs/images/dashboard-agent.png)

### 可以这样和 Agent 说

在弹窗用铅笔给常用窗口命名，例如「资金」。授权后直接在对话中指定浏览器和窗口名称。未命名时可以直接指定窗口 ID。

> 用 EgoHeader 简要列出两个浏览器里已授权的 Space 和当前组。只列勾选的头名、是否暂停和规则覆盖的标签数，不要显示值。

> 在 Ego Lite 的「资金」里一次设置 x-use-ppe=1 和 x-tt-env=ppe_fund_test。先核对窗口和版本，保留现有 Filter，改完读回确认。

> 暂停「资金」的 Header，保留所有输入。稍后我说恢复时再启用。

> 列出 EgoHeader 已授权的窗口，告诉我「结算联调」现在勾选了哪些请求头、匹配哪些域名。先不要改。

> 只把「结算联调」的 x-tt-env 改成 ppe_settle_fix，保持其他请求头和 Filter 不变。改完读回配置，告诉我规则安装状态和覆盖的标签数。

> 撤销你刚才对「结算联调」的修改，再核对一次。「回归对照」保持原样。

规则已安装只说明浏览器端完成了配置，实际进入哪个环境还需通过网络请求或服务端结果确认。

### CLI 示例

先查窗口，再用同一条记录里的实例号、窗口 ID 和版本号。下面的数字和域名都是示例，写入前替换成当前值。每次改动后重新读取版本，发生冲突时先核对其他人的改动。

```bash
egoh spaces --brief --json
egoh get --instance 12345 --space 56789
egoh explain --instance 12345 --space 56789 https://api.example.test/v1/order --method POST --type xmlhttprequest
egoh set --instance 12345 --space 56789 --rev 8 x-use-ppe=1 x-tt-env=ppe_settle_fix
egoh get --instance 12345 --space 56789

# 以下按需单独使用，窗口别名必须唯一
egoh pause --space "结算联调"
egoh resume --space "结算联调"
egoh use --space "结算联调" "回归组"
egoh open --space "结算联调" https://finance.example.test/settlement --active
egoh site --space "结算联调"
egoh undo --space "结算联调" --ref UNDO_ID
egoh apply-file --space "结算联调" ./egoheader.json
```

`spaces` 会列出 `[PID/windowId]`。`apply-file` 要求文件只含一组可完整应用的规则。**`use off` 会解除当前绑定。** 临时停用请用 `pause`，或在弹窗取消勾选「启用 Header」。`use` 切组会保留此窗口各组的临时修改和暂停状态，传入「默认组」可切回。

- `set` 一次可改多个头。同名多行时会修改最后一条勾选的行，全部未勾选时会启用最后一条。`unset` 删除全部同名行，包含未勾选的备选值。
- 已有配置时，省略域名会保留原 Filter。首次由 Agent 配置时默认限当前网页域名。没有可识别的网页或规则状态是 `pending` 时，请核对 Filter 和勾选项，按需显式传入 `--domain` 或 `domains`。

### 和 Ego Lite 一起联调

用户平时打开的窗口直接使用 `--instance` 和 `--space`。仅当 Agent 已通过 `ego-browser` 控制某个 Task Space 时，才使用 `--ego-space`。例如 Agent 拿到 `task.spaceId = 7`，可以先核对对应窗口。

```bash
egoh resolve --ego-space 7
egoh get --ego-space 7
# 假设上一步返回 revision 为 8
egoh set --ego-space 7 --rev 8 x-use-ppe=1 x-tt-env=ppe_example
egoh get --ego-space 7
```

Task Space 编号和扩展窗口 ID 是两套编号。CLI 通过该任务中的标签查询窗口 ID，再和 Ego Lite 桥接的授权列表核对。它不会接管窗口、读取页面内容或自动授权。多个 Ego Lite 实例需指定 `--instance`。未授权时，在总览中核对窗口后手动授权。规则安装后可让 `ego-browser` 在同一任务中刷新页面并检查实际请求。

### 可选的 MCP 接入

执行 `egoh mcp-config`，按客户端要求添加 `ego-header` 这个 stdio 服务。仅需注册 Native Host 时仍可用 `pnpm run install:native`。

先用 `ego_header_spaces` 的 `brief: true` 查窗口，未授权的窗口只计入总数。随后把同一条记录的 `instancePid` 和 `windowId`（转为字符串，传入 `space`）交给 `ego_header_get` 或 `ego_header_set`，写入时用 `expectedRev` 传回读到的 `revision`。同名会拒绝操作，重连后重新获取实例号。

<details>
<summary>全部 10 个 MCP 工具与参数</summary>

所有工具都接受可选的 `instancePid`。只读工具只有一个授权窗口时可省略 `space`；**所有写操作（含 `open`、`undo`）都必须显式传入非空 `space`**，并建议附带 `expectedRev` 防并发覆盖。

| 工具 | 用途 | 其他参数 |
| --- | --- | --- |
| `ego_header_spaces` | 列出已授权窗口、白名单请求头和可用组。简版省略值和详细配置 | `brief?` |
| `ego_header_get` | 读取配置、`revision` 与规则安装状态 | `space?` |
| `ego_header_explain` | 纯本地干跑诊断某 URL / 方法 / 资源类型是否命中规则及未命中原因 | `url`, `space?`, `method?`, `resourceType?`, `tabId?` |
| `ego_header_use` | 切换到指定组，传 `off` 解除绑定 | `space`, `preset`, `expectedRev?` |
| `ego_header_set` | 设置白名单请求头，可指定域名 | `space`, `headers`, `domains?`, `expectedRev?` |
| `ego_header_pause` | 暂停或恢复，保留配置 | `space`, `paused`, `expectedRev?` |
| `ego_header_unset` | 移除所有同名白名单请求头 | `space`, `names`, `expectedRev?` |
| `ego_header_open` | 确认规则匹配后打开网址 | `space`, `url`, `active?`, `expectedRev?` |
| `ego_header_undo` | 撤销该窗口最近一次可撤销的 Agent 修改 | `space`, `undoId?`, `expectedRev?` |
| `ego_header_site_summary` | 查看 Cookie 属性、Storage 键名和大小，不返回原始值 | `tabId?`, `space?` |

</details>

### 权限和记录

- 窗口授权只在本次会话有效，请求头权限会保留。Agent 只能修改授权窗口中的白名单非敏感请求头，不能更改响应头、CSP 或其他受保护规则的作用范围。
- 默认白名单为 `x-use-ppe`、`x-tt-env`、`x-tt-stress`、`x-canary` 和 `x-traffic-env`。`Cookie`、`Authorization` 等敏感头的值会被隐藏。白名单内的值对 Agent 可见，请勿在其中放置凭据。
- 多人或多个客户端同时修改时，先读取 `revision`，再用 CLI 的 `--rev` 或 MCP 的 `expectedRev` 校验版本。总览底部会按需显示最近 20 条 Agent 操作，可撤销的最新变更旁会有「撤销」按钮。

## 排查问题

**窗口之间如何隔离？** EgoHeader 用 `windowId` 识别普通窗口，跟踪标签创建、关闭和跨窗口移动。每条 `declarativeNetRequest` 会话规则都限定在非空的 `tabIds` 列表上。没有匹配标签时不生成全局规则。

```mermaid
flowchart LR
  A["结算联调 · 标签 11、12"] --> RA["x-tt-env = ppe_settle_a"]
  B["回归对照 · 标签 21"] --> RB["x-tt-env = ppe_settle_b"]
  C["日常浏览"] --> RC["不添加请求头"]
  RA --> Site["同一个测试网址"]
  RB --> Site
  RC --> Site
```

**工具栏的标记是什么意思？** 彩色短名表示该标签已被规则覆盖，`||` 表示暂停，`!` 表示已有配置但当前标签未被覆盖。请检查每行的勾选状态、域名和 Filter。

**为什么仍看到旧环境？** 先核对实际请求的域名和请求类型，尤其是页面和 API 使用不同域名的情况。再试硬刷新或在开发者工具中禁用缓存。没有标签归属的请求（`tabId = -1`）不会应用 Space 规则。

## 本地开发与测试

```bash
pnpm run dev        # 监听变化并构建 dist/
pnpm run typecheck  # TypeScript 类型检查
pnpm run test       # Vitest 和 Native Messaging、CLI、MCP 集成测试
pnpm run check      # 类型检查、测试、生产构建
```

## License

MIT
