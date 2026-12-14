import { isSensitiveHeaderName, validateHeaderRow } from '../shared/compiler'
import { NATIVE_HOST_NAME, makeId } from '../shared/constants'
import { parseImportJson } from '../shared/import-export'
import { redactSiteSummaryForAgent } from '../shared/storage-utils'
import type { BridgeStatus, SpaceSummary } from '../shared/types'
import { allowedDomain, allowedHeader } from './policy'
import { controlledOpenUrl, normalizeHttpUrl } from './controlled-open'
import { readSiteData } from './site-data'
import { appendAudit, changeSpace, serialize, type SyncRules, getAgentPolicy, getBindings, getPresets } from './state'

export interface NativeCommandEnvelope {
  id: string
  actor?: 'cli' | 'mcp'
  cmd: string
  params?: Record<string, unknown>
}

export interface BridgeCallbacks {
  getSpaces: () => Promise<SpaceSummary[]>
  syncRules: SyncRules
  notifyUi: () => void
}

export class NativeBridgeController {
  private port: chrome.runtime.Port | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private connected = false
  private mcpConfig: string | null = null
  private instancePid: number | null = null
  private lastConnectedAt: number | null = null
  private lastError: string | null = null
  private backoffMs = 2000
  private callbacks: BridgeCallbacks

  constructor(callbacks: BridgeCallbacks) {
    this.callbacks = callbacks
  }

  async getStatus(): Promise<BridgeStatus> {
    const policy = await getAgentPolicy()
    return {
      enabled: policy.enabled,
      connected: this.connected,
      mcpConfig: this.connected ? this.mcpConfig : null,
      instancePid: this.connected ? this.instancePid : null,
      lastConnectedAt: this.lastConnectedAt,
      lastError: this.lastError,
      extensionId: chrome.runtime.id,
      hostName: NATIVE_HOST_NAME,
    }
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

  async reconnect(): Promise<BridgeStatus> {
    this.disconnect()
    this.lastError = null
    this.backoffMs = 2000
    await this.ensureConnection()
    return this.getStatus()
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
      this.instancePid = msg.pid
      this.mcpConfig = JSON.stringify(msg.mcpConfig, null, 2)
      this.lastConnectedAt = Date.now()
      this.lastError = null
      this.backoffMs = 2000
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

  private async resolveAuthorizedWindow(spaceQuery: unknown, allowedWindowIds: number[]): Promise<SpaceSummary> {
    const spaces = await this.callbacks.getSpaces()
    const authorized = spaces.filter((s) => allowedWindowIds.includes(s.windowId))

    if (authorized.length === 0) {
      const e = new Error('尚未授权任何 Space 给 Agent，请在 EgoHeader 的 Agent 标签页勾选允许的 Space')
      ;(e as { code?: string }).code = 'NEEDS_USER_GRANT'
      throw e
    }

    const q = String(spaceQuery ?? '').trim()
    if (!q) {
      if (authorized.length === 1) return authorized[0]
      const e = new Error('存在多个已授权 Space，请通过 --space 指定 windowId 或别名')
      ;(e as { code?: string }).code = 'AMBIGUOUS_SPACE'
      throw e
    }

    const asNum = Number(q)
    const matches = authorized.filter(
      (s) =>
        (Number.isInteger(asNum) && s.windowId === asNum) ||
        (s.binding?.alias && s.binding.alias.toLowerCase() === q.toLowerCase()) ||
        (s.binding?.shortName && s.binding.shortName.toLowerCase() === q.toLowerCase())
    )
    if (Number.isInteger(asNum)) {
      const byId = authorized.find((s) => s.windowId === asNum)
      if (byId) return byId
    }
    if (matches.length > 1)
      throw Object.assign(new Error('Space 名称不唯一，请使用 windowId'), { code: 'AMBIGUOUS_SPACE' })
    if (matches.length === 1) return matches[0]

    const existsUnauthorized = spaces.some(
      (s) =>
        (Number.isInteger(asNum) && s.windowId === asNum) ||
        (s.binding?.alias && s.binding.alias.toLowerCase() === q.toLowerCase())
    )
    const e = new Error(
      existsUnauthorized ? `Space "${q}" 未授权给 Agent，请在 EgoHeader UI 中勾选授权` : `未找到在线 Space "${q}"`
    )
    ;(e as { code?: string }).code = existsUnauthorized ? 'NEEDS_USER_GRANT' : 'TARGET_GONE'
    throw e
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
      const e = new Error('Agent 访问已关闭，请在 EgoHeader 的 Agent 标签页开启')
      ;(e as { code?: string }).code = 'AGENT_DISABLED'
      throw e
    }

    const p = env.params || {}
    const actor = env.actor || 'cli'

    if (env.cmd === 'spaces.list') {
      const [spaces, presets] = await Promise.all([this.callbacks.getSpaces(), getPresets()])
      const authorized = spaces
        .filter((s) => policy.allowedWindowIds.includes(s.windowId))
        .map((s) => ({
          windowId: s.windowId,
          alias: s.binding?.alias || `Space ${s.windowId.toString().slice(-2)}`,
          shortName: s.binding?.shortName || null,
          presetId: s.binding?.presetId || null,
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
        }))
      return {
        authorizedSpaces: authorized,
        totalOpenSpaces: spaces.length,
        presets: presets.map((pr) => ({
          id: pr.id,
          name: pr.name,
          shortName: pr.shortName,
          domains: pr.filter.mode === 'all' ? ['*'] : pr.filter.domains,
        })),
        allowedHeaders: policy.allowedHeaders,
      }
    }

    if (env.cmd === 'headers.get') {
      const target = await this.resolveAuthorizedWindow(p.space, policy.allowedWindowIds)
      return {
        windowId: target.windowId,
        alias: target.binding?.alias || `Space ${target.windowId.toString().slice(-2)}`,
        revision: target.binding?.revision ?? target.revision,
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

    if (env.cmd === 'headers.use') {
      const target = await this.resolveAuthorizedWindow(p.space, policy.allowedWindowIds)
      if (typeof p.expectedRev === 'number' && (target.binding?.revision ?? target.revision) !== p.expectedRev) {
        const e = new Error(
          `版本冲突: 当前 revision=${target.binding?.revision ?? target.revision}, 传入=${p.expectedRev}`
        )
        ;(e as { code?: string }).code = 'REVISION_CONFLICT'
        throw e
      }

      const presetQuery = p.preset === null || p.preset === 'off' ? null : String(p.preset || '').trim()
      let resolvedPresetId: string | null = null
      if (presetQuery) {
        const presets = await getPresets()
        const found = presets.find(
          (pr) =>
            pr.id === presetQuery ||
            pr.name.toLowerCase() === presetQuery.toLowerCase() ||
            pr.shortName.toLowerCase() === presetQuery.toLowerCase()
        )
        if (!found) {
          throw new Error(`未找到预设 "${presetQuery}"`)
        }
        for (const h of found.headers) {
          if (h.enabled) this.assertHeaderAllowed(h.name, policy.allowedHeaders)
        }
        resolvedPresetId = found.id
      }

      const { binding, undo, revision, ruleState, coveredTabs } = await changeSpace(
        target.windowId,
        { presetId: resolvedPresetId },
        'agent',
        this.callbacks.syncRules
      )
      await appendAudit({
        actor,
        action: 'headers.use',
        windowId: target.windowId,
        spaceAlias: binding?.alias || target.binding?.alias,
        summary: presetQuery ? `切换到预设 ${presetQuery}` : '解除环境绑定',
        ok: true,
        undoId: undo.id,
      })
      this.callbacks.notifyUi()

      return {
        windowId: target.windowId,
        revision,
        presetId: binding?.presetId ?? null,
        ruleState,
        coveredTabs,
        serverObservation: 'unknown',
        undoId: undo.id,
      }
    }

    if (env.cmd === 'headers.set' || env.cmd === 'headers.unset') {
      const target = await this.resolveAuthorizedWindow(p.space, policy.allowedWindowIds)
      const bindings = await getBindings()
      const current = bindings[target.windowId]
      if (typeof p.expectedRev === 'number' && (current?.revision ?? target.revision) !== p.expectedRev) {
        const e = new Error(`版本冲突: 当前 revision=${current?.revision ?? target.revision}, 传入=${p.expectedRev}`)
        ;(e as { code?: string }).code = 'REVISION_CONFLICT'
        throw e
      }

      const updates = Array.isArray(p.headers) ? (p.headers as Array<{ name: string; value?: string }>) : []
      if (updates.length === 0) throw new Error('未提供要修改的 Header')

      const nextHeaders = [...(current?.headers || [])]
      const changedNames: string[] = []

      for (const item of updates) {
        const name = String(item.name || '').trim()
        this.assertHeaderAllowed(name, policy.allowedHeaders)
        if (env.cmd === 'headers.set') {
          const value = String(item.value ?? '')
          const check = validateHeaderRow({ name, value, operation: 'set' })
          if (!check.valid) throw new Error(check.reason)
          const idx = nextHeaders.findIndex((h) => h.name.toLowerCase() === name.toLowerCase())
          if (idx >= 0) {
            nextHeaders[idx] = { ...nextHeaders[idx], name, value, enabled: true, operation: 'set' }
          } else {
            nextHeaders.push({ id: makeId('h'), enabled: true, name, value, operation: 'set' })
          }
          changedNames.push(`${name}=${value}`)
        } else {
          const idx = nextHeaders.findIndex((h) => h.name.toLowerCase() === name.toLowerCase())
          if (idx >= 0) nextHeaders.splice(idx, 1)
          changedNames.push(`-${name}`)
        }
      }

      // Optional domain update if explicitly passed
      let nextFilter = current?.filter || { mode: 'domains' as const, domains: [] as string[] }
      if (Array.isArray(p.domains) && p.domains.length > 0) {
        nextFilter = { mode: 'domains', domains: p.domains.map(String) }
      } else if (nextFilter.mode === 'domains' && nextFilter.domains.length === 0 && target.activeTabOrigin) {
        // Convenience: auto-scope to active tab's host if Space had no domains yet
        try {
          nextFilter = { mode: 'domains', domains: [new URL(target.activeTabOrigin).hostname] }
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
        spaceAlias: binding?.alias,
        summary: changedNames.join(', '),
        ok: true,
        undoId: undo.id,
      })
      this.callbacks.notifyUi()

      return {
        windowId: target.windowId,
        alias: binding?.alias,
        revision,
        changed: changedNames,
        filter: binding?.filter,
        ruleState,
        coveredTabs,
        serverObservation: 'unknown',
        undoId: undo.id,
      }
    }

    if (env.cmd === 'headers.applyFile') {
      const target = await this.resolveAuthorizedWindow(p.space, policy.allowedWindowIds)
      const rawJson = String(p.content || '')
      const preview = parseImportJson(rawJson)
      if (preview.presets.length !== 1 || preview.warnings.length) {
        throw new Error(preview.warnings[0] || '文件必须包含且仅包含一个可完整应用的预设')
      }
      const first = preview.presets[0]
      for (const h of first.headers) {
        if (h.enabled) this.assertHeaderAllowed(h.name, policy.allowedHeaders)
      }
      const { binding, undo, revision, ruleState, coveredTabs } = await changeSpace(
        target.windowId,
        {
          patch: {
            headers: first.headers,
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
        spaceAlias: binding?.alias,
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

    if (env.cmd === 'open') {
      const target = await this.resolveAuthorizedWindow(p.space, policy.allowedWindowIds)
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
        spaceAlias: target.binding?.alias,
        summary: `受控打开 ${new URL(result.url).origin}`,
        ok: true,
      })
      this.callbacks.notifyUi()
      return result
    }

    if (env.cmd === 'undo') {
      const target = await this.resolveAuthorizedWindow(p.space, policy.allowedWindowIds)
      const {
        binding,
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
        spaceAlias: binding?.alias || target.binding?.alias,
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
      const target = await this.resolveAuthorizedWindow(p.space, policy.allowedWindowIds)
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
