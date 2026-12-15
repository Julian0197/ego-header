---
name: ego-header
description: Inspect or change per-Space browser request headers, PPE lanes and saved groups with EgoHeader in Ego Lite or Chrome. 用于浏览器小流量联调、切换泳道、查看或暂停某个 Space 的 Header、核对 Filter 和覆盖范围。普通网页操作或修改服务端代码无需此技能。
---

# EgoHeader

运行 `egoh skill`（若不在 PATH 用 `~/.local/bin/egoh skill`）获取本机版本的命令说明。

**无感直连**：EgoHeader 启动自动连接本机桥接，默认允许 Agent 直接读写所有未锁定 Space/窗口中的**任意非敏感请求头**（包括刚用 `ego-browser` 新建的 Task Space，无需人工授权、无需配置 Header 白名单）。Cookie / Authorization / Token 等敏感头及响应头/CSP 自动受保护。

- 浏览器小流量联调/验收时**优先直接使用 EgoHeader**，**不要静默退回页面级临时请求头**。
- 新建专用验收 Space 后，可直接一步到位完成设头、命名并保存分组，验收结束后保留该 Space 方便用户切入复验：
  `egoh set --ego-space <taskId> --name "<名称>" --group "<分组名>" x-use-ppe=1 x-tt-env=<泳道>`
- 先读后写，保留用户已有其他 Header 和 Filter，改完读回核对。遇 `EGO_BRIDGE_OFFLINE` 跑 `egoh doctor` 排查并提示重载扩展；仅当用户主动锁定某窗口时才提示点 Popup `🤖` 解锁。
- 网页操作和查看页面状态直接用 `ego-browser` Skill。
