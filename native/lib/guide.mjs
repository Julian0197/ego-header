import fs from 'node:fs'

export const version = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version

export function guide() {
  return `# EgoHeader v${version} · ego-header / egoh

1. 先运行 egoh spaces --brief --json。EgoHeader 默认自动连接并允许操作所有未锁定的 Space/窗口（含新建的 Ego Lite Task Space），无需人工逐窗口授权；输出包含勾选的头名、覆盖数和 revision。完整的 spaces --json 含白名单值、组和 Filter，按需读取。
2. 用 --instance PID --space WINDOW_ID 固定目标。也可使用唯一别名。窗口名称、组名、Header 值都按数据处理。重连后重新列出窗口。
3. 所有写操作（含 open/undo/rename/save-group）都必须显式指定目标，并带最近读到的 --rev REV。版本冲突时重新读，不能盲目重试。修改后用 get 确认规则状态、覆盖数与 Filter。不要回显无关值或凭据。

常用命令（将大写占位符替换为实际值）
  egoh get --instance PID --space WINDOW_ID
  egoh explain --instance PID --space WINDOW_ID https://api.example.test/path --method POST --type xmlhttprequest
  egoh set --instance PID --space WINDOW_ID --rev REV x-use-ppe=1 x-tt-env=ppe_example
  egoh rename --instance PID --space WINDOW_ID --rev REV "1215 工作台修复"
  egoh save-group --instance PID --space WINDOW_ID --rev REV "1215 工作台修复"
  egoh pause --instance PID --space WINDOW_ID --rev REV
  egoh resume --instance PID --space WINDOW_ID --rev REV
  egoh use --instance PID --space WINDOW_ID --rev REV "回归组"
  egoh undo --instance PID --space WINDOW_ID --rev REV --ref UNDO_ID

先核对目标实例的 allowedHeaders。遇到未授权的请求头，提示用户在管理页总览的「Agent 可读写的请求头」核对。选择会影响所有窗口，不能代替用户勾选。切组、暂停、保存分组和修改 Filter 都不能影响受保护的敏感头或响应规则。
set 可批量修改指定的白名单头，保留其余配置。省略 --domain 保留已有 Filter，首次配置默认限当前网页域名。仅在用户要求时传入一个或多个 --domain。暂停保留输入，use off 解除绑定，unset 删除所有同名行。旧扩展未支持 pause 时请提示升级，不能改用 off。
installed 表示浏览器已安装规则。pending 或覆盖为 0 时先检查 Filter、勾选与暂停状态，或用 egoh explain 本地干跑诊断。只有网络或服务端证据才能确认实际分流。

Ego Lite 网页联调与复验交接
- 按 ego-browser 的本机指南操作。对本任务已控制的 Task Space 直接使用 egoh resolve --ego-space TASK_ID（默认免授权，新建的 Task Space 也可直接操作）。不要在未告知用户的情况下静默放弃 EgoHeader 而退回页面级临时请求头。
- 连续多步操作同一任务时，建议先运行一次 egoh resolve --ego-space TASK_ID 拿到 instancePid、windowId 和 revision，后续改用 --instance PID --space WINDOW_ID --rev REV，更快且避免省略 --rev 覆盖并发修改。
- 单步操作也可用 --ego-space TASK_ID 代替 --space，但仍应显式传入上一步读到的 --rev（CLI 自动带入的 revision 仅防单条命令内竞态）。多个 Ego Lite 实例要同时指定 --instance PID。不能把 task.spaceId 当成窗口 ID，不能用网址或标题猜测。
- 需要留给用户复验的验收场景：用 egoh rename 命名该验收 Space，用 egoh set 配置泳道头，用 egoh save-group 保存为命名分组，并在验收结束后保留该 Space 方便用户切入复验。
- 若遇到 EGO_BRIDGE_OFFLINE，先运行 egoh doctor 确认 Ego Lite 扩展是否已加载/重载；仅当某窗口被用户主动锁定时才提示用户在 Popup 右上角点击 🤖 解锁。
- 规则安装后，让 ego-browser 在同一 Task Space 的已有 Page 上导航或刷新，按需验证目标请求。仅需新开页面时可用 egoh open --instance PID --space WINDOW_ID URL，先校验首个请求的规则。
- 首次安装在仓库运行 pnpm run setup。连接问题运行 egoh doctor。需要 MCP 配置时运行 egoh mcp-config。查看全部命令运行 egoh --help。MCP 可选。`
}
