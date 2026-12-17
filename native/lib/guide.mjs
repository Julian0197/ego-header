import fs from 'node:fs'

export const version = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version

export function guide() {
  return `# EgoHeader v${version} · ego-header / egoh

1. 先运行 egoh spaces --brief --json。EgoHeader 默认自动连接并允许读写所有未锁定 Space/窗口中的任意非敏感请求头（含新建的 Ego Lite Task Space），无需人工授权或白名单配置；敏感头（Cookie/Authorization/Token 等）与响应头/CSP 自动受保护。
2. 用 --instance PID --space WINDOW_ID（或唯一别名）固定目标；对 ego-browser 已控制的 Task Space 直接用 --ego-space TASK_ID。
3. 所有写操作都必须显式指定目标，并建议带 --rev REV 防并发覆盖。修改后用 get 核对规则状态与覆盖数。不要回显无关值或凭据。

常用命令（将大写占位符替换为实际值）
  egoh get --instance PID --space WINDOW_ID
  egoh explain --instance PID --space WINDOW_ID https://api.example.test/path --method POST --type xmlhttprequest
  egoh set --ego-space TASK_ID --name "1215 工作台修复" --group "1215 工作台修复" x-use-ppe=1 x-tt-env=ppe_example
  egoh set --instance PID --space WINDOW_ID --rev REV x-fe-env=ppe_fe --domain api.example.test
  egoh unset --instance PID --space WINDOW_ID --rev REV x-tt-env
  egoh rename --instance PID --space WINDOW_ID --rev REV "1215 工作台修复"
  egoh save-group --instance PID --space WINDOW_ID --rev REV "1215 工作台修复"
  egoh delete-group --instance PID "1215 工作台修复"
  egoh pause --instance PID --space WINDOW_ID --rev REV
  egoh resume --instance PID --space WINDOW_ID --rev REV
  egoh use --instance PID --space WINDOW_ID --rev REV "回归组"
  egoh undo --instance PID --space WINDOW_ID --rev REV --ref UNDO_ID

行为说明
- set 一次可改多个非敏感请求头，保留其余配置。新 Space 省略 --domain 时默认对整个 Space 所有站点生效（与弹窗一致）；传入一个或多个 --domain 可限定域名，传 --domain all 可恢复全部站点。
- set 同时传入 --name 与 --group 时，会在同一次操作中完成设头、命名 Space 并保存分组；若已有分组与当前 Header + Filter 完全一致，会自动复用该已有组（reusedGroup: true），不重复建组。一次性联调通常只传 --name 即可，不必每次建新组；清理旧组用 delete-group。
- installed 表示浏览器已安装规则；pending 或覆盖为 0 时用 egoh explain 本地干跑诊断，实际分流仍以网络或服务端证据为准。
- 暂停用 pause（保留输入），解除绑定用 use off，删除同名行用 unset。

Ego Lite 网页联调与复验交接
- 配合 ego-browser 使用：对本任务已控制的 Task Space 直接用 --ego-space TASK_ID，不要在未告知用户的情况下静默退回页面级临时请求头。
- 验收需用户复验时，给 Space 命名并保存分组，且保留该 Space 不关闭。
- 若遇 EGO_BRIDGE_OFFLINE，跑 egoh doctor 确认 Ego Lite 扩展已加载/重载；仅当某窗口被用户锁定时才提示点 Popup 右上角 🤖 解锁。
- 首次安装在仓库运行 pnpm run setup，排查连接运行 egoh doctor，查看全部命令运行 egoh --help。`
}
