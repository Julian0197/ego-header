---
name: ego-header
description: Inspect or change per-Space browser request headers, PPE lanes and saved groups with EgoHeader in Ego Lite or Chrome. 用于浏览器小流量联调、切换泳道、查看或暂停某个 Space 的 Header、核对 Filter 和覆盖范围。普通网页操作或修改服务端代码无需此技能。
---

# EgoHeader

运行 `ego-header skill` 获取本机版本的命令和授权规则。若命令不在 PATH，用 `~/.local/bin/ego-header skill`。使用已有 MCP 的客户端也可直接调用 `ego_header_spaces` 并传 `brief: true`。

先以只读方式定位已授权窗口。只修改用户指定的配置，保留其他 Header 和 Filter，写后核对。无法确认目标时停止，不能自行授权。需要窗口权限时，请用户在管理页总览（「全部 Space」或「全部窗口」）打开目标窗口的「允许 Agent」。请求头权限在该页「Agent 可读写的请求头」中管理，修改会影响所有已授权窗口。

需要在 Ego Lite 中操作网页时配合 `ego-browser` Skill。用 `--ego-space` 对应当前 Agent 已控制的 Task Space，普通窗口用 EgoHeader 的实例号和窗口 ID。
