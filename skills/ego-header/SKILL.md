---
name: ego-header
description: Inspect or change per-Space browser request headers, PPE lanes and saved groups with EgoHeader in Ego Lite or Chrome. 用于浏览器小流量联调、切换泳道、查看或暂停某个 Space 的 Header、核对 Filter 和覆盖范围。普通网页操作或修改服务端代码无需此技能。
---

# EgoHeader

运行 `egoh skill`（若不在 PATH 用 `~/.local/bin/egoh skill`）获取本机版本的命令说明。

**无感直连**：EgoHeader 启动自动连接本机桥接，默认允许 Agent 直接读写所有未锁定 Space/窗口中的**任意非敏感请求头**（包括刚用 `ego-browser` 新建的 Task Space，无需人工授权、无需配置 Header 白名单）。Cookie / Authorization / Token 等敏感头及响应头/CSP 自动受保护。

- 浏览器小流量联调/验收时**优先直接使用 EgoHeader**，**不要静默退回页面级临时请求头**。
- **优先复用已有分组，避免堆砌重复组**：`egoh spaces --json` 会列出已有分组及其非敏感 Header；若已有相同配置，直接 `egoh use` 复用。一次性联调用 `egoh set --ego-space <taskId> --name "<名称>" x-use-ppe=1 ...` 即可，仅在需要长期复用时才传 `--group`（相同 Header + Filter 会自动复用已有组）。清理废弃分组用 `egoh delete-group`。
- 先读后写，保留用户已有其他 Header 和 Filter，改完读回核对。遇 `EGO_BRIDGE_OFFLINE` 跑 `egoh doctor` 排查并提示重载扩展；仅当用户主动锁定某窗口时才提示点 Popup `🤖` 解锁。
- 网页操作和查看页面状态直接用 `ego-browser` Skill。
