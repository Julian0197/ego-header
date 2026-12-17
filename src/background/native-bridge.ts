import { isSensitiveHeaderName, validateHeaderRow } from '../shared/compiler'
import { explainSpaceRequest } from '../shared/explain'
import { LANE_COLORS, NATIVE_HOST_NAME, deriveShortName, makeId } from '../shared/constants'
import {
  currentGroup,
  findMatchingGroup,
  findSimilarHeaderGroup,
  isUserGroup,
  spaceLabel,
  switchGroupPatch,
} from '../shared/groups'
import type { AgentPolicy, BridgeStatus, DomainFilter, HeaderRow, SpaceBinding, SpaceSummary } from '../shared/types'
import { allowedHeader, isWindowAllowed } from './policy'
import {
  appendAudit,
  changeSpace,
  deletePresetRecord,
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
  actor?: 'cli'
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
    if (msg.type === 'hello_ack' && typeof msg.pid === 'number') {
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
      actor: 'cli',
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

  private assertHeaderAllowed(name: string): void {
    const lower = name.trim().toLowerCase()
    if (isSensitiveHeaderName(lower)) {
      const e = new Error(`安全策略禁止 Agent 操作敏感 Header: ${name}`)
      ;(e as { code?: string }).code = 'SENSITIVE_HEADER_BLOCKED'
      throw e
    }
  }

  private validateSpaceName(raw: unknown): string {
    const name = String(raw ?? '').trim()
    if (!name) throw Object.assign(new Error('Space 名称不能为空'), { code: 'INVALID_ARGUMENT' })
    if (/^\d+$/.test(name))
      throw Object.assign(new Error('纯数字用于窗口 ID，名称请加上文字'), { code: 'INVALID_ARGUMENT' })
    if (name.length > 36) throw Object.assign(new Error('Space 名称不能超过 36 个字符'), { code: 'INVALID_ARGUMENT' })
    return name
  }

  private async upsertSafeGroup(
    rawName: unknown,
    headers: HeaderRow[],
    filter: DomainFilter,
    fallbackColor: string | undefined,
    rawColor: unknown
  ): Promise<{
    presetId: string
    name: string
    shortName: string
    color: string
    savedHeaders: string[]
    reused: boolean
    similarGroup?: string
  }> {
    const name = String(rawName ?? '').trim()
    if (!name || name === '默认组')
      throw Object.assign(new Error('请提供有效的分组名称（不能为「默认组」）'), { code: 'INVALID_ARGUMENT' })
    if (name.length > 36) throw Object.assign(new Error('分组名称不能超过 36 个字符'), { code: 'INVALID_ARGUMENT' })
    if (filter.rules?.some((r) => r.type === 'tab')) {
      throw Object.assign(new Error('标签过滤仅本次会话有效，无法保存到分组'), { code: 'INVALID_ARGUMENT' })
    }
    const safeHeaders = headers.filter((h) => allowedHeader(h.name))
    if (!safeHeaders.length) {
      throw Object.assign(new Error('当前 Space 没有可保存的非敏感 Header'), { code: 'INVALID_ARGUMENT' })
    }
    const presets = await getPresets()
    const userGroups = presets.filter(isUserGroup)
    const existing = userGroups.find((pr) => pr.name.toLowerCase() === name.toLowerCase())
    let similarGroup: string | undefined
    if (existing) {
      const hasProtected =
        existing.headers.some((h) => !allowedHeader(h.name)) || (existing.responseHeaders?.length ?? 0) > 0
      if (hasProtected) {
        throw Object.assign(new Error(`分组「${existing.name}」包含敏感请求头或响应规则，Agent 不能覆盖`), {
          code: 'SENSITIVE_HEADER_BLOCKED',
        })
      }
    } else {
      // Reuse an existing saved group if it already has identical effective headers & filter
      const identical = findMatchingGroup(userGroups, safeHeaders, filter, [])
      if (identical) {
        return {
          presetId: identical.id,
          name: identical.name,
          shortName: identical.shortName,
          color: identical.color,
          savedHeaders: safeHeaders.map((h) => h.name),
          reused: true,
        }
      }
      const similar = findSimilarHeaderGroup(userGroups, safeHeaders)
      if (similar) similarGroup = similar.name
    }
    const color =
      typeof rawColor === 'string' && /^#[0-9a-f]{6}$/i.test(rawColor.trim())
        ? rawColor.trim()
        : (existing?.color ?? fallbackColor ?? LANE_COLORS[0].hex)
    const shortName = existing?.shortName ?? deriveShortName(name)
    const presetId = existing?.id ?? makeId('preset')
    await savePresetRecord({
      id: presetId,
      name,
      shortName,
      color,
      headers: safeHeaders.map((h) => ({ ...h })),
      responseHeaders: [],
      filter,
    })
    return {
      presetId,
      name,
      shortName,
      color,
      savedHeaders: safeHeaders.map((h) => h.name),
      reused: false,
      ...(similarGroup ? { similarGroup } : {}),
    }
  }

  executeAgentCommand(env: NativeCommandEnvelope): Promise<unknown> {
    return serialize(() => this.runCommand(env))
  }

  private async runCommand(env: NativeCommandEnvelope): Promise<unknown> {
    const policy = await getAgentPolicy()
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
              .filter((h) => allowedHeader(h.name))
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
          headers: pr.headers
            .filter((h) => h.enabled && allowedHeader(h.name))
            .map((h) => ({ name: h.name, value: h.value, operation: h.operation })),
        })),
      }
    }

    if (env.cmd === 'groups.delete') {
      const query = String(p.name ?? p.preset ?? '').trim()
      if (!query || query === '默认组') {
        throw Object.assign(new Error('请指定要删除的分组名称或 ID（不能删除「默认组」）'), {
          code: 'INVALID_ARGUMENT',
        })
      }
      const groups = (await getPresets()).filter(isUserGroup)
      const byId = groups.find((pr) => pr.id === query)
      const matches = byId ? [byId] : groups.filter((pr) => pr.name.toLowerCase() === query.toLowerCase())
      if (matches.length > 1) {
        throw Object.assign(new Error('存在多个同名分组，请使用 presetId 删除'), { code: 'AMBIGUOUS_GROUP' })
      }
      const found = matches[0]
      if (!found) {
        throw Object.assign(new Error(`未找到分组「${query}」`), { code: 'GROUP_NOT_FOUND' })
      }
      const hasProtected =
        found.headers.some((h) => !allowedHeader(h.name)) || (found.responseHeaders?.length ?? 0) > 0
      if (hasProtected) {
        throw Object.assign(new Error(`分组「${found.name}」包含敏感请求头或响应规则，Agent 不能删除`), {
          code: 'SENSITIVE_HEADER_BLOCKED',
        })
      }
      await deletePresetRecord(found.id)
      await appendAudit({
        actor,
        action: 'groups.delete',
        summary: `删除分组「${found.name}」`,
        ok: true,
      })
      this.callbacks.notifyUi()
      return { deleted: found.name, presetId: found.id }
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
          value: allowedHeader(h.name) ? h.value : '[REDACTED]',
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
            kind === 'request' && allowedHeader(row.name)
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
        this.assertHeaderAllowed(name)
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

      // Optional domain update if explicitly passed; fresh Space defaults to all sites (just like Popup)
      let nextFilter: DomainFilter =
        current?.filter ||
        (policy.allowedDomains.length
          ? { mode: 'domains', domains: [...policy.allowedDomains] }
          : { mode: 'all', domains: [] })
      if (Array.isArray(p.domains) && p.domains.length > 0) {
        const rawDomains = p.domains.map((d) => String(d).trim()).filter(Boolean)
        if (rawDomains.length === 1 && (rawDomains[0] === '*' || rawDomains[0].toLowerCase() === 'all')) {
          nextFilter = { ...nextFilter, mode: 'all', domains: [] }
        } else {
          nextFilter = { ...nextFilter, mode: 'domains', domains: rawDomains }
        }
      }

      // Optional atomic Space rename + named group save on `headers.set`
      let nextAlias = spaceLabel(target)
      if (env.cmd === 'headers.set' && p.name !== undefined) {
        nextAlias = this.validateSpaceName(p.name)
      }
      let savedGroup: Awaited<ReturnType<NativeBridgeController['upsertSafeGroup']>> | null = null
      if (env.cmd === 'headers.set' && p.group !== undefined) {
        savedGroup = await this.upsertSafeGroup(p.group, nextHeaders, nextFilter, current?.color, p.color)
      }
      if (env.cmd === 'headers.set' && p.name !== undefined) {
        await renameWindow(target.windowId, nextAlias)
      }

      const patch: Partial<SpaceBinding> = {
        headers: nextHeaders,
        filter: nextFilter,
        ...(savedGroup ? { presetId: savedGroup.presetId, shortName: savedGroup.shortName, color: savedGroup.color } : {}),
      }
      const { binding, undo, revision, ruleState, coveredTabs } = await changeSpace(
        target.windowId,
        {
          patch,
          summary: `${env.cmd === 'headers.set' ? '设置' : '移除'} ${changedNames.join(', ')}${savedGroup ? ` · 保存组「${savedGroup.name}」` : ''}`,
        },
        'agent',
        this.callbacks.syncRules
      )
      await appendAudit({
        actor,
        action: env.cmd,
        windowId: target.windowId,
        spaceAlias: nextAlias,
        summary: `${changedNames.join(', ')}${savedGroup ? ` · 分组「${savedGroup.name}」` : ''}`,
        ok: true,
        undoId: undo.id,
      })
      this.callbacks.notifyUi()

      return {
        windowId: target.windowId,
        alias: nextAlias,
        revision,
        changed: changedNames,
        ...(savedGroup
          ? {
              presetId: savedGroup.presetId,
              group: savedGroup.name,
              reusedGroup: savedGroup.reused,
              ...(savedGroup.similarGroup ? { similarGroup: savedGroup.similarGroup } : {}),
            }
          : {}),
        paused: binding?.paused ?? false,
        filter: binding?.filter,
        ruleState,
        coveredTabs,
        serverObservation: 'unknown',
        undoId: undo.id,
      }
    }

    if (env.cmd === 'space.rename') {
      const name = this.validateSpaceName(p.name)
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
      if (!current)
        throw Object.assign(new Error('当前 Space 尚未配置任何 Header，请先使用 set 配置'), {
          code: 'INVALID_ARGUMENT',
        })
      const saved = await this.upsertSafeGroup(p.name, current.headers, current.filter, current.color, p.color)
      const { revision, ruleState, coveredTabs } = await changeSpace(
        target.windowId,
        {
          patch: { presetId: saved.presetId, shortName: saved.shortName, color: saved.color },
          summary: `保存为分组「${saved.name}」`,
        },
        'agent',
        this.callbacks.syncRules
      )
      await appendAudit({
        actor,
        action: 'groups.save',
        windowId: target.windowId,
        spaceAlias: spaceLabel(target),
        summary: `保存为分组「${saved.name}」(${saved.savedHeaders.length} 条头)`,
        ok: true,
      })
      this.callbacks.notifyUi()
      return {
        windowId: target.windowId,
        alias: spaceLabel(target),
        presetId: saved.presetId,
        group: saved.name,
        reusedGroup: saved.reused,
        ...(saved.similarGroup ? { similarGroup: saved.similarGroup } : {}),
        shortName: saved.shortName,
        revision,
        ruleState,
        coveredTabs,
        savedHeaders: saved.savedHeaders,
      }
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

    throw new Error(`未知命令: ${env.cmd}`)
  }
}
