---
name: ego-header
description: Inspect or change per-Space browser request headers, PPE lanes and saved groups with EgoHeader in Ego Lite or Chrome. 用于浏览器小流量联调、切换泳道、查看或暂停某个 Space 的 Header、核对 Filter 和覆盖范围。普通网页操作或修改服务端代码无需此技能。
---

# EgoHeader

运行 `ego-header skill`（或 `egoh skill`）获取本机版本的命令和规则。若命令不在 PATH，用 `~/.local/bin/ego-header skill`。使用已有 MCP 的客户端也可直接调用 `ego_header_spaces` 并传 `brief: true`。

**默认免授权直连**：EgoHeader 扩展启动后自动连接本机桥接，并默认允许 Agent 直接操作所有未锁定的 Space/窗口（包括刚用 `ego-browser` 新建的 Task Space），无需逐个等待用户手工点击授权。敏感头（Cookie/Authorization/Token 等）仍受扩展强制保护。

- 浏览器小流量联调/验收时**优先直接使用 EgoHeader** 配置泳道请求头；**不要在未告知用户的情况下静默退回页面级临时请求头**。
- 需要留给用户复验的验收场景：用 `egoh rename` 给验收 Space 起清晰名称，用 `egoh set` 配好泳道头，并用 `egoh save-group` 保存为命名分组，且保留该 Space 不关闭，方便用户直接切入复验。
- 先以只读方式定位目标窗口，只修改用户指定的配置，保留其他 Header 和 Filter，写后读回核对。若遇到 `EGO_BRIDGE_OFFLINE`，先运行 `egoh doctor` 排查并提示用户在 Ego Lite 重载 EgoHeader 扩展；仅当某窗口被用户主动锁定时才提示点 Popup 右上角 `🤖` 解锁。

需要在 Ego Lite 中操作网页时配合 `ego-browser` Skill。用 `--ego-space` 对应当前 Agent 已控制的 Task Space，普通窗口用 EgoHeader 的实例号和窗口 ID。
