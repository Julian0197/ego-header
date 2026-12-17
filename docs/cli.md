# EgoHeader CLI

[首页 / Home](../README.md) · [中文指南](guide.zh-CN.md) · [English guide](guide.en.md) · [Skill](../skills/ego-header/SKILL.md)

## 安装 / Setup · macOS

安装扩展后，在仓库根目录运行以下命令。只用浏览器界面可以跳过这一步。

After loading the extension, run these commands from the repository root. Skip this step if you only use the browser UI.

```bash
pnpm run setup
egoh doctor --json
egoh spaces --brief --json
```

安装脚本注册当前用户的 Native Messaging Host，并将 `ego-header`、`egoh` 和 Skill 链接到本仓库。请保留仓库目录。如果找不到命令，将 `~/.local/bin` 加入 `PATH`。`installed` 表示安装完整，`ready` 表示有在线可用窗口。

Setup registers a per-user Native Messaging host and links the CLI and skill to this checkout. Keep the checkout in place. If `egoh` is missing, add `~/.local/bin` to `PATH`. Look for `installed` to confirm installation and `ready` for an available window.

> [!IMPORTANT]
> 默认允许 Agent 读写所有未锁定窗口的非敏感请求头。点弹窗的机器人按钮或在总览关闭**允许 Agent**，即可锁定该窗口。锁定只在当前会话有效。
>
> Agents can read and write non-sensitive request headers in all unlocked windows by default. Click the robot button or turn off **允许 Agent** in the overview to lock a window for this session.

敏感头（如 `Cookie` 和 `Authorization`）会被拦截并脱敏。Agent 无法修改响应头或 CSP。

Sensitive headers such as `Cookie` and `Authorization` are blocked and redacted. Agents cannot modify response headers or CSP.

## 读写与验证 / Read, update, verify

将 `12345`、`56789`、`8` 换成同一条记录的 `instancePid`、`windowId` 和 `revision`。每次写入前核对最新版本号，冲突时重新读取。

Replace `12345`, `56789`, and `8` with the `instancePid`, `windowId`, and `revision` from one record. Use the latest revision for each write and re-read on conflict.

```bash
egoh get --instance 12345 --space 56789
egoh set --instance 12345 --space 56789 --rev 8 \
  --domain api.example.test --name Checkout --group Staging \
  x-use-ppe=1 x-tt-env=ppe_settle_fix
egoh get --instance 12345 --space 56789
```

`explain` 只在本地检查过滤条件。用 Network 或服务端日志确认真实路由。

`explain` checks filters locally without sending a request. Verify actual routing in Network or server logs.

```bash
egoh explain --instance 12345 --space 56789 https://api.example.test/api/order \
  --method POST --type xmlhttprequest
```

| 命令 / Option | 行为 | Behavior |
| --- | --- | --- |
| `set` | 更新最后一条同名勾选行，可同时命名窗口和保存组（同 Header + Filter 自动复用已有组）。 | Updates the last checked match. Use `--name` and `--group` to name the window and save/reuse a matching group. |
| `delete-group` | 删除指定的非敏感命名分组。 | Deletes a non-sensitive saved group. |
| `--domain` | 省略时保留已有过滤条件，新窗口默认全部站点生效。传主机名收窄，传 `all` 放开。 | Omit to keep current filters. A fresh window defaults to all sites. Pass a host to narrow scope or `all` to clear the domain restriction. |
| `unset` | 删除所有同名行，包括未勾选行。 | Removes all matching rows, including unchecked ones. |
| `pause` / `resume` | 暂停或恢复，保留输入。 | Pauses or resumes without losing inputs. |
| `use` | 传 `默认组` 切回默认组，传 `off` 解除绑定。 | Pass `默认组` for the default group or `off` to unbind. |

### 更多示例 / More examples

各行独立使用。请替换窗口别名、`REV` 和 `UNDO_ID`。Run each example separately with your unique window alias, `REV`, and `UNDO_ID`.

```bash
egoh rename --space Checkout --rev REV Orders
egoh save-group --space Checkout --rev REV Staging
egoh delete-group --instance 12345 Staging
egoh unset --space Checkout --rev REV x-tt-env
egoh pause --space Checkout --rev REV
egoh resume --space Checkout --rev REV
egoh use --space Checkout --rev REV Staging
egoh undo --space Checkout --rev REV --ref UNDO_ID
```

### Ego Lite Task Space

对 `ego-browser` 已控制的 Task Space 使用 `task.spaceId`。多实例时加 `--instance`。

Use `task.spaceId` for a Task Space controlled by `ego-browser`. Add `--instance` if multiple instances are running.

```bash
egoh resolve --ego-space 7
egoh get --ego-space 7
egoh set --ego-space 7 --rev REV --domain api.example.test x-tt-env=ppe_example
egoh get --ego-space 7
```

`egoh --help` · [CLI 源码 / Source](../native/bin/ego-header.mjs) · [Agent 指南 / Agent guide](../native/lib/guide.mjs)
