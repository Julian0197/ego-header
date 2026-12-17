---
name: ego-header
description: Inspect or change per-Space browser request headers, PPE lanes and saved groups with EgoHeader (ModHeader for Ego Lite / Chrome). 用于浏览器小流量联调、切换泳道（x-tt-env / x-use-ppe / x-fe-env）、配合 ego-browser 做 PPE 验收或留一个 Space 给用户复验、查看/暂停/删除/复用 Header 分组、本地诊断 Filter 命中。纯服务端改代码或普通无泳道网页浏览无需此技能。
---

# EgoHeader (`egoh`)

**无感直连**：EgoHeader 启动自动建连，默认允许读写所有未锁定 Space/窗口中的**任意非敏感请求头**（包括刚用 `ego-browser` 新建的 Task Space，无需人工授权或 Header 白名单）。Cookie / Authorization / Token 等敏感头及响应头/CSP 自动受保护。

> **沙箱说明**：`egoh` 需要访问本机 `~/.ego-header/hosts/*.sock` 及 `ego-browser`。若终端报 `SANDBOX_BLOCKED` / `EPERM` / `MODULE_NOT_FOUND`，**直接用 `BypassSandbox: true` 重试**，不要误以为安装损坏或放弃 EgoHeader！

## 高频命令（读完直接执行，完整参考可运行 `egoh skill`）

```bash
# 1. 列出在线 Space 与已有分组（含非敏感 Header，优先复用已有组）
egoh spaces --brief --json
egoh spaces --json

# 2. 对 ego-browser 控制的 Task Space 设泳道头并命名（新 Space 省略 --domain 默认全站生效）
egoh set --ego-space <taskId> --name "<名称>" x-use-ppe=1 x-tt-env=<泳道>

# 3. 复用已有分组 / 仅在需要长期复用时保存分组（同 Header+Filter 自动复用，不建重复组）
egoh use --ego-space <taskId> "<已有组名>"
egoh set --ego-space <taskId> --name "<名称>" --group "<长期复用组名>" x-use-ppe=1 x-tt-env=<泳道>

# 4. 读回核对 / 本地干跑诊断 / 清理废弃分组 / 排查连接
egoh get --ego-space <taskId>
egoh explain --ego-space <taskId> https://api.example.test/path --method POST --type xmlhttprequest
egoh delete-group --instance <PID> "<废弃组名>"
egoh doctor --json
```

## 协作约束
- **优先直接使用 EgoHeader**：浏览器小流量联调/验收时不要在未告知用户的情况下静默退回页面级临时请求头。
- **避免堆砌重复组**：先看 `spaces --json` 里的已有分组，有相同 Header 直接 `egoh use`；一次性验收只用 `--name` 命名 Space 即可，不必每次加 `--group`；验收需用户复验时保留该 Space 不关闭。
- **排障分流**：遇 `EGO_BRIDGE_OFFLINE` 跑 `egoh doctor --json` 并提示用户在 Ego Lite 重载 EgoHeader 扩展；仅当某窗口被用户手动锁定时才提示点 Popup 右上角 `🤖` 解锁。
- 网页操作和查看页面数据直接用 `ego-browser` Skill。
