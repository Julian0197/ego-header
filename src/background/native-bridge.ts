import { isSensitiveHeaderName, validateHeaderRow } from '../shared/compiler'
import { explainSpaceRequest } from '../shared/explain'
import { LANE_COLORS, NATIVE_HOST_NAME, deriveShortName, makeId } from '../shared/constants'
import { currentGroup, isUserGroup, spaceLabel, switchGroupPatch } from '../shared/groups'
import { parseImportJson } from '../shared/import-export'
import { redactSiteSummaryForAgent } from '../shared/storage-utils'
import type { AgentPolicy, BridgeStatus, SpaceSummary } from '../shared/types'
import { allowedDomain, allowedHeader, isWindowAllowed } from './policy'
import { controlledOpenUrl, normalizeHttpUrl } from './controlled-open'
import { readSiteData } from './site-data'
import {
  appendAudit,
  changeSpace,
  serialize,
  type SyncRules,
  getAgentPolicy,
  getPresets,
  recordDetectedBrowser,
  renameWindow,
  savePresetRecord,
} from './state'

export interface NativeCommandEnvelope {
  id: string
  actor?: 'cli' | 'mcp'
  cmd: string
  params?: Record<string, unknown>
}

export interface BridgeCallbacks {
  getSpaces: (policy: AgentPolicy, windowId?: number) => Promise<SpaceSummary[]>
  syncRules: SyncRules
  notifyUi: () => void
}

export class NativeBridgeController {
  private port: chrome.runtime.Port | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private connected = false
  private lastError: string | null = null
  private backoffMs = 2000
  private callbacks: BridgeCallbacks

  constructor(callbacks: BridgeCallbacks) {
    this.callbacks = callbacks
  }

  getStatus(): BridgeStatus {
    return { connected: this.connected, failed: !!this.lastError }
  }

  async ensureConnection(): Promise<void> {
    const policy = await getAgentPolicy()
    if (!policy.enabled) {
      this.disconnect()
      return
    }
    if (this.port) return
    this.connectNow()
  }

  disconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.port) {
      try {
        this.port.disconnect()
      } catch {
        // ignore
      }
      this.port = null
    }
    this.connected = false
  }

  async reconnect(): Promise<void> {
    this.disconnect()
    this.lastError = null
    this.backoffMs = 2000
    await this.ensureConnection()
  }

  private connectNow(): void {
    try {
      const port = chrome.runtime.connectNative(NATIVE_HOST_NAME)
      this.port = port
      this.connected = false

      port.onMessage.addListener((msg: unknown) => {
        void this.handleIncoming(msg)
      })

      port.onDisconnect.addListener(() => {
        if (this.port !== port) return
        const err = chrome.runtime.lastError?.message || 'Native Host 已断开'
        this.port = null
        this.connected = false
        this.lastError = err
        this.callbacks.notifyUi()
        void this.scheduleReconnect()
      })

      port.postMessage({
        type: 'hello',
        extensionId: chrome.runtime.id,
        browser: navigator.userAgent,
        strictWindowId: true,
        ts: Date.now(),
      })
      this.callbacks.notifyUi()
    } catch (err) {
      this.connected = false
      this.lastError = err instanceof Error ? err.message : String(err)
      this.callbacks.notifyUi()
      void this.scheduleReconnect()
    }
  }

  private async scheduleReconnect(): Promise<void> {
    const policy = await getAgentPolicy()
    if (!policy.enabled) return
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    const delay = this.backoffMs
    this.backoffMs = Math.min(this.backoffMs * 2, 30_000)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.ensureConnection()
    }, delay)
  }

  private sendResponse(id: string, payload: Record<string, unknown>): void {
    if (!this.port) return
    try {
      this.port.postMessage({ type: 'response', id, ...payload })
    } catch {
      // ignore if disconnected
    }
  }

  private async handleIncoming(raw: unknown): Promise<void> {
    if (!raw || typeof raw !== 'object') return
    const msg = raw as Record<string, unknown>
    if (msg.type === 'hello_ack' && typeof msg.pid === 'number' && msg.mcpConfig) {
      this.connected = true
      this.lastError = null
      this.backoffMs = 2000
      if (typeof msg.browserName === 'string') {
        await recordDetectedBrowser(msg.browserName)
      }
      this.callbacks.notifyUi()
      return
    }
    if (msg.type === 'ping') {
      this.port?.postMessage({ type: 'pong', ts: Date.now() })
      return
    }
    if (msg.type !== 'request' || typeof msg.id !== 'string' || typeof msg.cmd !== 'string') {
      return
    }

    const envelope: NativeCommandEnvelope = {
      id: msg.id,
      actor: msg.actor === 'mcp' ? 'mcp' : 'cli',
      cmd: msg.cmd,
      params: (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>,
    }

    try {
      const result = await this.executeAgentCommand(envelope)
      this.sendResponse(envelope.id, { ok: true, data: result })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const code = (err as { code?: string })?.code || 'COMMAND_FAILED'
      await appendAudit({
        actor: envelope.actor || 'cli',
        action: envelope.cmd,
        summary: `执行失败: ${message}`,
        ok: false,
        error: code,
      })
      this.callbacks.notifyUi()
      this.sendResponse(envelope.id, { ok: false, code, error: message })
    }
  }

  private async resolveAuthorizedWindow(spaceQuery: unknown, policy: AgentPolicy): Promise<SpaceSummary> {
    const q = String(spaceQuery ?? '').trim()
    const id = /^\d+$/.test(q) ? Number(q) : undefined
    if (id !== undefined && !isWindowAllowed(id, policy))
      throw Object.assign(new Error('该 Space 已被锁定禁止 Agent 操作，请在 EgoHeader 中点击 🤖 解锁'), {
        code: 'NEEDS_USER_GRANT',
      })
    const spaces = await this.callbacks.getSpaces(policy, id)
    const authorized = spaces.filter((s) => isWindowAllowed(s.windowId, policy))

    if (authorized.length === 0) {
      const e = new Error('当前没有可操作的 Space（可能均被锁定），请在 EgoHeader 中点击 🤖 解锁')
      ;(e as { code?: string }).code = 'NEEDS_USER_GRANT'
      throw e
    }

    if (!q) {
      if (authorized.length === 1) return authorized[0]
      const e = new Error('存在多个已授权 Space，请通过 --space 指定 windowId 或别名')
      ;(e as { code?: string }).code = 'AMBIGUOUS_SPACE'
      throw e
    }

    // A numeric ID must never fall back to an alias after a window closes.
    const matches = authorized.filter((s) =>
      id !== undefined
        ? s.windowId === id
        : [spaceLabel(s), s.binding?.shortName].some((name) => name?.toLowerCase() === q.toLowerCase())
    )
    if (matches.length > 1)
      throw Object.assign(new Error('Space 名称不唯一，请使用 windowId'), { code: 'AMBIGUOUS_SPACE' })
    if (matches.length === 1) return matches[0]

    throw Object.assign(new Error('目标 Space 未授权或已关闭，请在管理页总览中核对'), {
      code: 'NEEDS_USER_GRANT',
    })
  }

  private assertHeaderAllowed(name: string, allowedHeaders: string[]): void {
    const lower = name.trim().toLowerCase()
    if (isSensitiveHeaderName(lower)) {
      const e = new Error(`安全策略禁止 Agent 操作敏感 Header: ${name}`)
      ;(e as { code?: string }).code = 'SENSITIVE_HEADER_BLOCKED'
      throw e
    }
    if (!allowedHeaders.includes(lower)) {
      const e = new Error(`Header "${name}" 不在 Agent 白名单内（允许: ${allowedHeaders.join(', ')}）`)
      ;(e as { code?: string }).code = 'HEADER_NOT_ALLOWED'
      throw e
    }
  }

  executeAgentCommand(env: NativeCommandEnvelope): Promise<unknown> {
    return serialize(() => this.runCommand(env))
  }

  private async runCommand(env: NativeCommandEnvelope): Promise<unknown> {
    const policy = await getAgentPolicy()
    if (!policy.enabled) {
      const e = new Error('Agent 访问已关闭，请在管理页总览中为目标窗口开启「允许 Agent」')
      ;(e as { code?: string }).code = 'AGENT_DISABLED'
      throw e
    }

    const p = env.params || {}
    const actor = env.actor || 'cli'

    if (env.cmd === 'spaces.list') {
      const [spaces, presets] = await Promise.all([this.callbacks.getSpaces(policy), getPresets()])
      const groups = presets.filter(isUserGroup)
      const authorized = spaces
        .filter((s) => isWindowAllowed(s.windowId, policy))
        .map((s) => {
          const group = currentGroup(s.binding, groups)
          return {
            windowId: s.windowId,
            alias: spaceLabel(s),
            focused: s.focused,
            group: group?.name ?? '默认组',
            shortName: s.binding?.shortName || null,
            presetId: group?.id ?? null,
            paused: s.binding?.paused ?? false,
            revision: s.binding?.revision ?? s.revision,
            tabCount: s.tabCount,
            coveredTabCount: s.coveredTabCount,
            ruleInstalled: s.ruleInstalled,
            activeTabOrigin: s.activeTabOrigin,
            headers: (s.binding?.headers || [])
              .filter((h) => allowedHeader(h.name, policy))
              .map((h) => ({ name: h.name, value: h.value, enabled: h.enabled, operation: h.operation })),
            filter: s.binding?.filter || null,
          }
        })
      return {
        authorizedSpaces: authorized,
        totalOpenSpaces: spaces.length,
        presets: groups.map((pr) => ({
          id: pr.id,
          name: pr.name,
          shortName: pr.shortName,
          domains: pr.filter.mode === 'all' ? ['*'] : pr.filter.domains,
        })),
        allowedHeaders: policy.allowedHeaders.filter((name) => allowedHeader(name, policy)),
      }
    }

    const target = await this.resolveAuthorizedWindow(p.space, policy)
    const current = target.binding
    const rev = current?.revision ?? target.revision
    if (p.expectedRev !== undefined && rev !== p.expectedRev) {
      throw Object.assign(new Error(`版本冲突: 当前 revision=${rev}, 传入=${p.expectedRev}`), {
        code: 'REVISION_CONFLICT',
      })
    }

    if (env.cmd === 'headers.get') {
      return {
        windowId: target.windowId,
        alias: spaceLabel(target),
        revision: rev,
        paused: target.binding?.paused ?? false,
        ruleInstalled: target.ruleInstalled,
        coveredTabCount: target.coveredTabCount,
        filter: target.binding?.filter || null,
        headers: (target.binding?.headers || []).map((h) => ({
          name: h.name,
          value: allowedHeader(h.name, policy) ? h.value : '[REDACTED]',
          enabled: h.enabled,
          operation: h.operation,
        })),
      }
    }

    if (env.cmd === 'headers.explain') {
      const url = String(p.url ?? '')
      const method = typeof p.method === 'string' ? p.method : undefined
      const resourceType = typeof p.resourceType === 'string' ? p.resourceType : undefined
      const tabId = typeof p.tabId === 'number' ? p.tabId : undefined
      return {
        windowId: target.windowId,
        alias: spaceLabel(target),
        revision: rev,
        ...explainSpaceRequest({
          binding: target.binding,
          tabIds: target.tabs.map((t) => t.id),
          url,
          method,
          resourceType,
          tabId,
          formatHeader: (row, kind) =>
            kind === 'request' && allowedHeader(row.name, policy)
              ? { name: row.name, operation: row.operation, ...(row.operation === 'set' ? { value: row.value } : {}) }
              : { name: row.name, operation: row.operation, ...(row.operation === 'set' ? { valueRedacted: true } : {}) },
        }),
      }
    }

    if (env.cmd === 'headers.use' || env.cmd === 'headers.pause') {
      const unchanged = () => ({
        windowId: target.windowId,
        revision: rev,
        presetId: current?.presetId ?? null,
        paused: current?.paused ?? false,
        ruleState: !current ? 'off' : current.paused ? 'paused' : target.ruleInstalled ? 'installed' : 'pending',
        coveredTabs: target.coveredTabCount,
        unchanged: true,
      })
      let change: Parameters<typeof changeSpace>[1]
      let summary: string
      if (env.cmd === 'headers.pause') {
        if (typeof p.paused !== 'boolean') throw new Error('请指定是否暂停')
        if (!current) throw new Error('当前 Space 尚未配置 Header')
        if (p.paused === current.paused) return unchanged()
        summary = p.paused ? '暂停 Header' : '恢复 Header'
        change = { patch: { paused: p.paused }, summary }
      } else {
        const query = String(p.preset ?? '').trim()
        if (!query) throw new Error('请指定组名')
        if (query === 'off') {
          if (!current) return unchanged()
          change = { presetId: null }
          summary = '解除环境绑定'
        } else {
          const presets = await getPresets()
          const byId = presets.find((pr) => pr.id === query)
          const matches = byId
            ? [byId]
            : presets.filter((pr) => [pr.name, pr.shortName].some((n) => n.toLowerCase() === query.toLowerCase()))
          if (matches.length > 1) throw new Error('组名不唯一，请使用组 ID')
          const found = matches[0]
          if (!found && query !== '默认组') throw new Error(`未找到组 "${query}"`)
          const groups = presets.filter(isUserGroup)
          // Keep explicit access to legacy samples, but never advertise them as saved groups.
          if (found && !isUserGroup(found)) groups.push(found)
          const patch = switchGroupPatch(current, groups, found?.id ?? null)
          if (!patch) return unchanged()
          summary = `切换到组 ${found?.name ?? '默认组'}`
          change = { patch, summary }
        }
      }
      const { binding, undo, revision, ruleState, coveredTabs } = await changeSpace(
        target.windowId,
        change,
        'agent',
        this.callbacks.syncRules
      )
      await appendAudit({
        actor,
        action: env.cmd,
        windowId: target.windowId,
        spaceAlias: spaceLabel(target),
        summary,
        ok: true,
        undoId: undo.id,
      })
      this.callbacks.notifyUi()
      return {
        windowId: target.windowId,
        revision,
        presetId: binding?.presetId ?? null,
        paused: binding?.paused ?? false,
        ruleState,
        coveredTabs,
        serverObservation: 'unknown',
        undoId: undo.id,
      }
    }

    if (env.cmd === 'headers.set' || env.cmd === 'headers.unset') {
      const updates = Array.isArray(p.headers) ? (p.headers as Array<{ name: string; value?: string }>) : []
      if (updates.length === 0) throw new Error('未提供要修改的 Header')

      let nextHeaders = [...(current?.headers || [])]
      const changedNames: string[] = []

      for (const item of updates) {
        const name = String(item.name || '').trim()
        this.assertHeaderAllowed(name, policy.allowedHeaders)
        const key = name.toLowerCase()
        if (env.cmd === 'headers.set') {
          const value = String(item.value ?? '')
          const check = validateHeaderRow({ name, value, operation: 'set' })
          if (!check.valid) throw new Error(check.reason)
          // Match the compiler's last-enabled-row precedence, preserving unchecked alternatives.
          let idx = -1
          for (let i = nextHeaders.length - 1; i >= 0; i--) {
            const row = nextHeaders[i]
            if (row.name.trim().toLowerCase() !== key) continue
            if (idx < 0 || row.enabled) idx = i
            if (row.enabled) break
          }
          if (idx >= 0) {
            nextHeaders[idx] = { ...nextHeaders[idx], name, value, enabled: true, operation: 'set' }
          } else {
            nextHeaders.push({ id: makeId('h'), enabled: true, name, value, operation: 'set' })
          }
          changedNames.push(`${name}=${value}`)
        } else {
          nextHeaders = nextHeaders.filter((h) => h.name.trim().toLowerCase() !== key)
          changedNames.push(`-${name}`)
        }
      }

      // Optional domain update if explicitly passed
      let nextFilter = current?.filter || { mode: 'domains' as const, domains: [] as string[] }
      if (Array.isArray(p.domains) && p.domains.length > 0) {
        nextFilter = { ...nextFilter, mode: 'domains', domains: p.domains.map(String) }
      } else if (!current && env.cmd === 'headers.set' && target.activeTabOrigin) {
        // Scope only a new binding to the active site. Preserve existing filters, even empty ones.
        try {
          nextFilter = { ...nextFilter, mode: 'domains', domains: [new URL(target.activeTabOrigin).hostname] }
        } catch {
          // ignore
        }
      }

      const { binding, undo, revision, ruleState, coveredTabs } = await changeSpace(
        target.windowId,
        {
          patch: { headers: nextHeaders, filter: nextFilter },
          summary: `${env.cmd === 'headers.set' ? '设置' : '移除'} ${changedNames.join(', ')}`,
        },
        'agent',
        this.callbacks.syncRules
      )
      await appendAudit({
        actor,
        action: env.cmd,
        windowId: target.windowId,
        spaceAlias: spaceLabel(target),
        summary: changedNames.join(', '),
        ok: true,
        undoId: undo.id,
      })
      this.callbacks.notifyUi()

      return {
        windowId: target.windowId,
        alias: spaceLabel(target),
        revision,
        changed: changedNames,
        paused: binding?.paused ?? false,
        filter: binding?.filter,
        ruleState,
        coveredTabs,
        serverObservation: 'unknown',
        undoId: undo.id,
      }
    }

    if (env.cmd === 'headers.applyFile') {
      const rawJson = String(p.content || '')
      const preview = parseImportJson(rawJson)
      if (preview.presets.length !== 1 || preview.warnings.length) {
        throw new Error(preview.warnings[0] || '文件必须包含且仅包含一个可完整应用的预设')
      }
      const first = preview.presets[0]
      for (const h of first.headers) {
        if (h.enabled) this.assertHeaderAllowed(h.name, policy.allowedHeaders)
      }
      const { undo, revision, ruleState, coveredTabs } = await changeSpace(
        target.windowId,
        {
          patch: {
            headers: first.headers,
            responseHeaders: first.responseHeaders,
            filter: first.filter,
            shortName: first.shortName,
            color: first.color,
            paused: false,
            presetId: null,
          },
          summary: `从文件应用配置 ${first.name}`,
        },
        'agent',
        this.callbacks.syncRules
      )
      await appendAudit({
        actor,
        action: 'headers.applyFile',
        windowId: target.windowId,
        spaceAlias: spaceLabel(target),
        summary: `应用文件配置 ${first.name}`,
        ok: true,
        undoId: undo.id,
      })
      this.callbacks.notifyUi()
      return {
        windowId: target.windowId,
        revision,
        appliedName: first.name,
        ruleState,
        coveredTabs,
        undoId: undo.id,
      }
    }

    if (env.cmd === 'space.rename') {
      const name = String(p.name ?? '').trim()
      if (!name) throw Object.assign(new Error('Space 名称不能为空'), { code: 'INVALID_ARGUMENT' })
      if (/^\d+$/.test(name)) throw Object.assign(new Error('纯数字用于窗口 ID，名称请加上文字'), { code: 'INVALID_ARGUMENT' })
      if (name.length > 36) throw Object.assign(new Error('Space 名称不能超过 36 个字符'), { code: 'INVALID_ARGUMENT' })
      await renameWindow(target.windowId, name)
      await appendAudit({
        actor,
        action: 'space.rename',
        windowId: target.windowId,
        spaceAlias: name,
        summary: `重命名窗口为「${name}」`,
        ok: true,
      })
      this.callbacks.notifyUi()
      return {
        windowId: target.windowId,
        alias: name,
        revision: rev,
      }
    }

    if (env.cmd === 'groups.save') {
      const name = String(p.name ?? '').trim()
      if (!name || name === '默认组')
        throw Object.assign(new Error('请提供有效的分组名称（不能为「默认组」）'), { code: 'INVALID_ARGUMENT' })
      if (name.length > 36) throw Object.assign(new Error('分组名称不能超过 36 个字符'), { code: 'INVALID_ARGUMENT' })
      if (!current) throw Object.assign(new Error('当前 Space 尚未配置任何 Header，请先使用 set 配置'), { code: 'INVALID_ARGUMENT' })
      if (current.filter.rules?.some((r) => r.type === 'tab')) {
        throw Object.assign(new Error('标签过滤仅本次会话有效，无法保存到分组'), { code: 'INVALID_ARGUMENT' })
      }
      const safeHeaders = current.headers.filter((h) => allowedHeader(h.name, policy))
      if (!safeHeaders.length) {
        throw Object.assign(new Error('当前 Space 没有可保存的白名单非敏感 Header'), { code: 'INVALID_ARGUMENT' })
      }
      const presets = await getPresets()
      const existing = presets.filter(isUserGroup).find((pr) => pr.name.toLowerCase() === name.toLowerCase())
      if (existing) {
        const hasProtected =
          existing.headers.some((h) => !allowedHeader(h.name, policy)) || (existing.responseHeaders?.length ?? 0) > 0
        if (hasProtected) {
          throw Object.assign(new Error(`分组「${existing.name}」包含受保护的请求头或响应规则，Agent 不能覆盖`), {
            code: 'HEADER_NOT_ALLOWED',
          })
        }
      }
      const color =
        typeof p.color === 'string' && /^#[0-9a-f]{6}$/i.test(p.color.trim())
          ? p.color.trim()
          : (existing?.color ?? current.color ?? LANE_COLORS[0].hex)
      const shortName = existing?.shortName ?? deriveShortName(name)
      const presetId = existing?.id ?? makeId('preset')
      await savePresetRecord({
        id: presetId,
        name,
        shortName,
        color,
        headers: safeHeaders.map((h) => ({ ...h })),
        responseHeaders: [],
        filter: current.filter,
      })
      const { revision, ruleState, coveredTabs } = await changeSpace(
        target.windowId,
        {
          patch: { presetId, shortName, color },
          summary: `保存为分组「${name}」`,
        },
        'agent',
        this.callbacks.syncRules
      )
      await appendAudit({
        actor,
        action: 'groups.save',
        windowId: target.windowId,
        spaceAlias: spaceLabel(target),
        summary: `保存为分组「${name}」(${safeHeaders.length} 条白名单头)`,
        ok: true,
      })
      this.callbacks.notifyUi()
      return {
        windowId: target.windowId,
        alias: spaceLabel(target),
        presetId,
        group: name,
        shortName,
        revision,
        ruleState,
        coveredTabs,
        savedHeaders: safeHeaders.map((h) => h.name),
      }
    }

    if (env.cmd === 'open') {
      const url = normalizeHttpUrl(String(p.url || ''))
      if (!allowedDomain(url, policy)) throw new Error('目标域名未授权')
      const result = await controlledOpenUrl({
        windowId: target.windowId,
        url,
        active: p.active === true,
        syncRules: this.callbacks.syncRules,
      })
      await appendAudit({
        actor,
        action: 'open',
        windowId: target.windowId,
        spaceAlias: spaceLabel(target),
        summary: `受控打开 ${new URL(result.url).origin}`,
        ok: true,
      })
      this.callbacks.notifyUi()
      return result
    }

    if (env.cmd === 'undo') {
      const {
        undo: undone,
        revision,
        ruleState,
      } = await changeSpace(
        target.windowId,
        {
          undoId: typeof p.undoId === 'string' ? p.undoId : undefined,
        },
        'agent',
        this.callbacks.syncRules
      )
      await appendAudit({
        actor,
        action: 'undo',
        windowId: target.windowId,
        spaceAlias: spaceLabel(target),
        summary: `撤销: ${undone.summary}`,
        ok: true,
      })
      this.callbacks.notifyUi()
      return {
        windowId: target.windowId,
        revision,
        undoneSummary: undone.summary,
        ruleState,
      }
    }

    if (env.cmd === 'site.summary') {
      const tabId = typeof p.tabId === 'number' ? p.tabId : target.activeTabId
      if (!tabId) throw new Error('当前 Space 没有活跃标签页')
      const data = await readSiteData(tabId, target.windowId, (origin) => allowedDomain(origin, policy))
      if (!data.origin) throw new Error('当前页面不是 HTTP(S) 站点')
      return {
        windowId: target.windowId,
        tabId,
        ...redactSiteSummaryForAgent(data),
      }
    }

    throw new Error(`未知命令: ${env.cmd}`)
  }
}
