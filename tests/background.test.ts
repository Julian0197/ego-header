// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest'
import { NativeBridgeController } from '../src/background/native-bridge'
import { getAgentPolicy, getBindings, getUndoMap, getWindowNames, saveAgentPolicy } from '../src/background/state'
import { STORAGE_KEYS } from '../src/shared/constants'
import type { ExtensionSnapshot, RuntimeRequest, SpaceBinding } from '../src/shared/types'

function area() {
  const data: Record<string, unknown> = {}
  return {
    get: async (keys: string | string[]) => structuredClone(Object.fromEntries([keys].flat().map((k) => [k, data[k]]))),
    set: async (items: Record<string, unknown>) => {
      Object.assign(data, structuredClone(items))
    },
    remove: async (key: string) => {
      delete data[key]
    },
    clear: async () => {
      for (const key of Object.keys(data)) delete data[key]
    },
  }
}

const filter = (...domains: string[]) => ({ mode: 'domains' as const, domains })
const header = (name: string, value = 'fixture') => ({
  id: name,
  name,
  value,
  operation: 'set' as const,
  enabled: true,
})
const tab = (id: number, windowId: number) => ({ id, windowId, url: 'https://a.test/path', active: true })
const tabs = [tab(11, 1), tab(22, 2)]
type Result = { ok: boolean; data: unknown; error?: string }
let listener: (msg: RuntimeRequest, from: object, reply: (result: Result) => void) => void
const request = async <T = ExtensionSnapshot>(msg: RuntimeRequest): Promise<T> => {
  const res = await new Promise<Result>((resolve) =>
    listener(msg, { id: 'fixture', url: 'chrome-extension://fixture/popup.html' }, resolve)
  )
  if (!res.ok) throw new Error(res.error)
  return res.data as T
}
const patch = (windowId: number, patch: Partial<SpaceBinding>) => request({ type: 'UPDATE_BINDING', windowId, patch })
const snapshot = () => request({ type: 'GET_SNAPSHOT' })
let tabCreated: (created: ReturnType<typeof tab>) => void
let tabAttached: () => void
let rules: chrome.declarativeNetRequest.Rule[]
let bridge: NativeBridgeController
const agent = (cmd: string, params: Record<string, unknown> = {}) =>
  bridge.executeAgentCommand({ id: 'test', cmd, params: { space: 1, ...params } })
const read = vi.fn(async () => [
  {
    documentId: 'doc',
    result: {
      origin: 'https://a.test',
      local: [{ key: 'user', value: '{"access_token":"MARKER"}', size: 25 }],
      session: [],
    },
  },
])

beforeEach(async () => {
  tabs.splice(0, tabs.length, tab(11, 1), tab(22, 2))
  read.mockClear()
  rules = []
  const event = { addListener: vi.fn() }
  vi.stubGlobal('chrome', {
    storage: { local: area(), session: area() },
    runtime: {
      id: 'fixture',
      onInstalled: event,
      onStartup: event,
      sendMessage: async () => {},
      onMessage: {
        addListener(fn: typeof listener) {
          listener = fn
        },
      },
    },
    contextMenus: { onClicked: event },
    windows: {
      getAll: async () =>
        [...new Set(tabs.map((t) => t.windowId))].map((id) => ({ id, tabs: tabs.filter((t) => t.windowId === id) })),
      get: async (id: number) => ({ id }),
      onRemoved: event,
    },
    tabs: {
      get: async (id: number) => ({ ...tabs.find((t) => t.id === id) }),
      create: async ({ windowId }: { windowId: number }) => {
        const t = tab(33, windowId)
        t.url = 'about:blank'
        tabs.push(t)
        return t
      },
      update: vi.fn(),
      onUpdated: event,
      onCreated: {
        addListener(fn: typeof tabCreated) {
          tabCreated = fn
        },
      },
      onRemoved: event,
      onAttached: {
        addListener(fn: typeof tabAttached) {
          tabAttached = fn
        },
      },
      onDetached: event,
      onReplaced: event,
    },
    cookies: {
      getAllCookieStores: async () => [{ id: '0', tabIds: [11, 22] }],
      getAll: vi.fn(async () => []),
      set: vi.fn(),
      remove: vi.fn(),
    },
    scripting: { executeScript: read },
    action: { setBadgeText: vi.fn(), setBadgeBackgroundColor: vi.fn() },
    declarativeNetRequest: {
      getSessionRules: async () => structuredClone(rules),
      updateSessionRules: vi.fn(
        async ({ addRules = [], removeRuleIds = [] }: chrome.declarativeNetRequest.UpdateRuleOptions) => {
          rules = [...rules.filter((r) => !removeRuleIds.includes(r.id)), ...structuredClone(addRules)]
        }
      ),
    },
  })
  vi.resetModules()
  const { scheduleSync } = await import('../src/background/index')
  await snapshot()
  await saveAgentPolicy({ blockedWindowIds: [], allowedDomains: [] })
  const initial = await snapshot()
  // Mirror the live service worker's storage-backed window lookup.
  bridge = new NativeBridgeController({
    getSpaces: async () => {
      const bindings = await getBindings()
      const names = await getWindowNames()
      return initial.spaces.map((s) => ({
        ...s,
        name: names[s.windowId] || s.name,
        customName: names[s.windowId],
        binding: bindings[s.windowId] || null,
      }))
    },
    syncRules: scheduleSync,
    notifyUi: () => {},
  })
})

it('rejects removed Agent site.summary command without reading storage or cookies', async () => {
  await expect(agent('site.summary', { tabId: 22 })).rejects.toThrow(/未知命令/)
  expect(read).not.toHaveBeenCalled()
  expect(chrome.cookies.getAll).not.toHaveBeenCalled()
})
it('redacts sensitive header values on both read surfaces while allowing non-sensitive custom headers', async () => {
  await patch(1, { headers: [header('Authorization', 'Bearer SECRET_MARKER'), header('x-fe-env', 'ppe_fe')] })
  for (const cmd of ['spaces.list', 'headers.get']) {
    const out = JSON.stringify(await agent(cmd))
    expect(out).not.toContain('SECRET_MARKER')
    expect(out).toContain('ppe_fe')
  }
})
it('blocks sensitive headers on write while allowing arbitrary non-sensitive headers directly', async () => {
  for (const name of ['Authorization', 'cookie', 'X-Auth-Token', 'x-api-key'])
    await expect(agent('headers.set', { headers: [header(name, 'secret')] })).rejects.toMatchObject({
      code: 'SENSITIVE_HEADER_BLOCKED',
    })
  const res = (await agent('headers.set', { headers: [header('x-fe-env', 'ppe_custom')] })) as {
    filter: { mode: string }
    ruleState: string
  }
  expect(res.filter.mode).toBe('all')
  expect(res.ruleState).toBe('installed')
})
it('does not expand protected rows, unpause them or discard them via presets', async () => {
  await patch(1, { headers: [header('Cookie')], filter: filter('a.test'), paused: true })
  await expect(agent('headers.set', { headers: [header('x-tt-env')], domains: ['b.test'] })).rejects.toThrow()
  await expect(agent('headers.use', { preset: 'off' })).rejects.toThrow()
  await agent('headers.set', { headers: [header('x-tt-env')] })
  expect((await getBindings())[1].paused).toBe(true)
})
it('respects a configured domain policy', async () => {
  await saveAgentPolicy({ allowedDomains: ['a.test'] })
  await expect(agent('headers.set', { headers: [header('x-tt-env')], domains: ['b.test'] })).rejects.toThrow()
})
it('only undoes the latest agent edit', async () => {
  await patch(1, { headers: [header('x-private')] })
  await patch(1, { headers: [] })
  await expect(agent('undo')).rejects.toThrow()
  const first = (await agent('headers.set', { headers: [header('x-tt-env')] })) as { undoId: string }
  await agent('headers.set', { headers: [header('x-use-ppe')] })
  await expect(agent('undo', { undoId: first.undoId })).rejects.toThrow()
  await expect(agent('undo')).resolves.toMatchObject({ revision: 5 })
})
it('defaults to all open windows enabled and clears stale locks on close and session reset', async () => {
  await chrome.storage.local.set({ [STORAGE_KEYS.AGENT_POLICY]: { enabled: false, allowedWindowIds: [1] } })
  await chrome.storage.session.clear()
  expect(await getAgentPolicy()).toEqual({ blockedWindowIds: [], allowedDomains: [] })
  await request({ type: 'SET_SPACE_ACCESS', windowId: 1, allowed: false })
  expect((await getAgentPolicy()).blockedWindowIds).toEqual([1])
  tabs.shift()
  await snapshot()
  expect((await getAgentPolicy()).blockedWindowIds).toEqual([])
  await request({ type: 'SET_SPACE_ACCESS', windowId: 2, allowed: false })
  await chrome.storage.session.clear()
  expect(await getAgentPolicy()).toEqual({ blockedWindowIds: [], allowedDomains: [] })
})
it('serializes read-modify-write across windows and undo stacks', async () => {
  await Promise.all([patch(1, { paused: true }), patch(2, { paused: true })])
  expect(Object.keys(await getBindings())).toEqual(['1', '2'])
  expect(Object.keys(await getUndoMap())).toEqual(['1', '2'])
})
it('checks the version inside the write queue', async () => {
  const writes = await Promise.allSettled(
    ['a', 'b'].map((value) => agent('headers.set', { expectedRev: 0, headers: [header('x-tt-env', value)] }))
  )
  expect(writes.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
})
it('does not retain rejected state or poison the next pause', async () => {
  await patch(1, { headers: [header('x-tt-env')], filter: filter('a.test') })
  vi.mocked(chrome.declarativeNetRequest.updateSessionRules).mockRejectedValueOnce(new Error('DNR rejected'))
  await expect(patch(2, { headers: [header('x-tt-env')], filter: filter('b.test') })).rejects.toThrow(/DNR rejected/)
  expect((await getBindings())[2]).toBeUndefined()
  expect((await getUndoMap())[2]).toBeUndefined()
  await patch(1, { paused: true })
  expect(rules).toHaveLength(0)
})
it('rejects controlled navigation without a matching main-frame rule', async () => {
  await patch(1, { headers: [header('x-tt-env')], filter: filter('https://a.test/api/') })
  await expect(request({ type: 'CONTROLLED_OPEN', windowId: 1, url: 'https://a.test/other' })).rejects.toThrow()
  expect(chrome.tabs.update).not.toHaveBeenCalled()
})
it('opens only after browser readback covers the placeholder', async () => {
  await patch(1, { headers: [header('x-tt-env')], filter: filter('a.test') })
  vi.mocked(chrome.declarativeNetRequest.updateSessionRules).mockResolvedValueOnce(undefined)
  await expect(request({ type: 'CONTROLLED_OPEN', windowId: 1, url: 'https://a.test/' })).rejects.toThrow()
  expect(chrome.tabs.update).not.toHaveBeenCalled()
})
it('reports pending presets and distinguishes badges', async () => {
  await expect(agent('headers.use', { preset: 'PPE-A' })).resolves.toMatchObject({
    ruleState: 'pending',
    coveredTabs: 0,
  })
  await patch(1, { filter: filter('a.test') })
  await request({ type: 'APPLY_PRESET', windowId: 2, presetId: 'preset_ppe_b' })
  await patch(2, { filter: filter('a.test') })
  expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ tabId: 11, text: 'PPEA' })
  expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ tabId: 22, text: 'PPEB' })
})

it.each(['SET_COOKIE', 'DELETE_COOKIE'] as const)('blocks %s after cross-site navigation', async (type) => {
  tabs[0].url = 'https://other.test/'
  const target = {
    tabId: 11,
    windowId: 1,
    origin: 'https://a.test',
    url: 'https://a.test/path',
    storeId: '0',
    documentId: 'doc',
  }
  const msg = { type, target, cookie: { name: 'test', hostOnly: true, value: 'new' }, cookieKey: 'fixture' }
  await expect(request(msg as RuntimeRequest)).rejects.toThrow(/跳转|变化/)
  expect(chrome.cookies.set).not.toHaveBeenCalled()
  expect(chrome.cookies.remove).not.toHaveBeenCalled()
})
it('blocks storage writes to tabs moved between windows at the same origin', async () => {
  tabs[0].windowId = 2
  const target = {
    tabId: 11,
    windowId: 1,
    origin: 'https://a.test',
    url: 'https://a.test/path',
    storeId: '0',
    documentId: 'doc',
  }
  await expect(
    request({ type: 'SET_WEB_STORAGE', target, area: 'session', key: 'marker', value: 'bad' } as RuntimeRequest)
  ).rejects.toThrow(/变化|移动/)
  expect(read).not.toHaveBeenCalled()
})

it('can pause independently when an unrelated replacement fails', async () => {
  for (const id of [1, 2]) await patch(id, { headers: [header('x-tt-env', String(id))], filter: filter('a.test') })
  vi.mocked(chrome.declarativeNetRequest.updateSessionRules).mockRejectedValueOnce(new Error('bad batch'))
  await patch(1, { paused: true })
  expect(rules.map((r) => r.condition.tabIds)).toEqual([[22]])
  expect((await getBindings())[1].paused).toBe(true)
})
it('restores browser rules if readback fails after DNR accepts a change', async () => {
  await patch(1, { headers: [header('x-tt-env', 'old')], filter: filter('a.test') })
  const get = vi.spyOn(chrome.declarativeNetRequest, 'getSessionRules')
  get.mockResolvedValueOnce(structuredClone(rules)).mockRejectedValueOnce(new Error('readback failed'))
  await expect(patch(1, { headers: [header('x-tt-env', 'new')] })).rejects.toThrow()
  expect(rules[0].action.requestHeaders?.[0].value).toBe('old')
})
it('checks site policy before collecting storage', async () => {
  await saveAgentPolicy({ allowedDomains: ['other.test'] })
  await expect(agent('site.summary')).rejects.toThrow()
  expect(read).not.toHaveBeenCalled()
})
it('does not accept an invalid import alongside a valid profile via CLI', async () => {
  const good = { headers: [header('x-use-ppe')], filters: [{ type: 'domain', value: 'a.test' }] }
  const bad = { ...good, filters: [{ type: 'resource', value: 'image' }] }
  await expect(agent('headers.applyFile', { content: JSON.stringify({ profiles: [good, bad] }) })).rejects.toThrow()
  expect(await getBindings()).toEqual({})
})
it('keeps serial revisions across off and denies a stale undo', async () => {
  await agent('headers.set', { headers: [header('x-tt-env')], domains: ['a.test'] })
  const off = (await agent('headers.use', { preset: 'off' })) as { revision: number; undoId: string }
  expect(off.revision).toBe(2)
  await agent('undo', { undoId: off.undoId })
  expect((await getBindings())[1].revision).toBe(3)
  await expect(agent('undo', { undoId: off.undoId })).rejects.toThrow()
})

it('keeps custom window names when unbinding and respects per-window locks', async () => {
  const named = await request({ type: 'RENAME_SPACE', windowId: 1, name: '结算联调' })
  expect(named.spaces[0].name).toBe('结算联调')
  expect(named.spaces[0].binding).toBeNull()
  await request({ type: 'SET_SPACE_ACCESS', windowId: 2, allowed: false })
  await expect(agent('spaces.list')).resolves.toMatchObject({ authorizedSpaces: [{ windowId: 1, alias: '结算联调' }] })
  await expect(agent('headers.get', { space: '结算联调' })).resolves.toMatchObject({ windowId: 1, alias: '结算联调' })
  await expect(request({ type: 'RENAME_SPACE', windowId: 2, name: '结算联调' })).rejects.toThrow(/已在其他窗口/)
  await request({ type: 'RENAME_SPACE', windowId: 2, name: '已锁定' })
  await expect(agent('headers.get', { space: '已锁定' })).rejects.toMatchObject({ code: 'NEEDS_USER_GRANT' })
  await patch(1, { filter: filter('a.test'), headers: [header('x-tt-env')] })
  await request({ type: 'UNBIND_SPACE', windowId: 1 })
  expect((await snapshot()).spaces[0].name).toBe('结算联调')
  expect((await request({ type: 'RENAME_SPACE', windowId: 1, name: '' })).spaces[0].name).toBe('a.test')
})
it('protects manual response rules and refuses global CSP', async () => {
  const responseHeaders = [header('Content-Security-Policy', "default-src 'self'")]
  await expect(patch(1, { responseHeaders, filter: { mode: 'all', domains: [] } })).rejects.toThrow()
  await patch(1, { responseHeaders, filter: filter('a.test') })
  await expect(agent('headers.use', { preset: 'off' })).rejects.toThrow()
  await expect(agent('headers.set', { headers: [header('x-tt-env')], domains: ['b.test'] })).rejects.toThrow()
  expect(JSON.stringify(await agent('headers.get'))).not.toContain('default-src')
  expect(rules[0].action.responseHeaders?.[0].value).toBe("default-src 'self'")
})
it('uses the browser match result before opening with URL exceptions', async () => {
  await patch(1, {
    filter: { ...filter('a.test'), rules: [{ type: 'url', mode: 'exclude', value: '*/blocked/*' }] },
    headers: [header('x-use-ppe')],
  })
  const testMatchOutcome = vi.fn().mockResolvedValue({ matchedRules: [{ ruleId: 2 }] })
  Object.assign(chrome.declarativeNetRequest, { testMatchOutcome })
  await expect(request({ type: 'CONTROLLED_OPEN', windowId: 1, url: 'https://a.test/blocked/url' })).rejects.toThrow()
  expect(testMatchOutcome).toHaveBeenCalledWith(
    expect.objectContaining({ tabId: 33, type: 'main_frame', method: 'get' })
  )
  expect(chrome.tabs.update).not.toHaveBeenCalled()
})

it('never drops advanced filters on Agent domain edits and rejects saving tab-specific presets', async () => {
  const rules = [{ type: 'tab' as const, mode: 'include' as const, value: '11' }]
  await patch(1, { headers: [header('x-tt-env')], filter: { ...filter('a.test'), rules } })
  await agent('headers.set', { headers: [header('x-tt-env')], domains: ['b.test'] })
  const b = (await getBindings())[1]
  expect(b.filter).toEqual({ ...filter('b.test'), rules })
  await expect(request({ type: 'SAVE_PRESET', preset: { ...b, name: 'tag' } })).rejects.toThrow(/标签/)
})
it('does not apply a response-only preset through the native bridge', async () => {
  const saved = await request({
    type: 'SAVE_PRESET',
    preset: {
      name: 'Policy',
      color: '#111111',
      shortName: 'policy',
      filter: filter('a.test'),
      headers: [],
      responseHeaders: [header('content-security-policy', "img-src 'self'")],
    },
  })
  await expect(agent('headers.use', { preset: 'Policy' })).rejects.toThrow(/响应头/)
  expect(rules).toHaveLength(0)
  await request({ type: 'APPLY_PRESET', presetId: saved.presets.find((p) => p.name === 'Policy')!.id, windowId: 1 })
  expect(rules[0].action.responseHeaders?.[0].value).toBe("img-src 'self'")
})

it('retains checked and unchecked rows in a window, restores Space bindings on restart, and applies saved presets', async () => {
  const headers = [header('x-first'), { ...header('x-second'), enabled: false }, header('x-third')]
  await patch(1, { headers, filter: filter('a.test') })
  const current = await snapshot()
  expect(current.spaces.find((s) => s.windowId === 1)?.binding?.headers).toEqual(headers)
  expect(current.spaces.find((s) => s.windowId === 2)?.binding).toBeNull()
  const saved = await request({
    type: 'SAVE_PRESET',
    preset: { name: 'Checked', shortName: 'CK', color: '#059669', headers, filter: filter('a.test') },
  })
  const presetId = saved.presets.find((p) => p.name === 'Checked')!.id
  await patch(1, { headers: [header('x-other')] })
  await chrome.storage.session.clear()
  rules = []
  const restored = await snapshot()
  expect(restored.spaces.find((s) => s.windowId === 1)?.binding?.headers).toEqual([header('x-other')])
  expect(restored.spaces.find((s) => s.windowId === 2)?.binding).toBeNull()
  expect(rules).toHaveLength(1)
  await request({ type: 'APPLY_PRESET', windowId: 2, presetId })
  expect((await getBindings())[2]).toMatchObject({ headers, filter: filter('a.test') })
  expect(rules).toHaveLength(2)
  expect(rules[1].condition.tabIds).toEqual([22])
  expect(rules[1].action.requestHeaders?.map((h) => h.header)).toEqual(['x-first', 'x-third'])
})

it('switches local Header edits without resetting the Space checkbox or leaking inactive rows', async () => {
  const { switchGroupPatch } = await import('../src/shared/groups')
  const baseline = [header('x-private', 'hidden-draft-value'), { ...header('x-traffic-env'), enabled: false }]
  const all = { mode: 'all' as const, domains: [] }
  await patch(1, { headers: baseline, filter: all, paused: true })
  const saved = await request({
    type: 'SAVE_PRESET',
    preset: {
      name: 'Other',
      color: '#334455',
      shortName: 'OT',
      headers: [header('x-use-ppe', '1')],
      filter: filter('a.test'),
    },
  })
  const group = saved.presets.find((p) => p.name === 'Other')!
  const select = async (id: string | null) => {
    const b = (await getBindings())[1]
    await patch(1, switchGroupPatch(b, [group], id)!)
  }
  await select(group.id)
  expect(rules).toHaveLength(0)
  expect((await getBindings())[1].paused).toBe(true)
  await patch(1, { headers: [header('x-tt-env', 'edited')], paused: false })
  expect(rules[0].condition).toMatchObject({ tabIds: [11], requestDomains: ['a.test'] })
  expect(JSON.stringify(await agent('spaces.list'))).not.toContain('hidden-draft-value')
  expect(JSON.stringify(await agent('headers.get'))).not.toContain('hidden-draft-value')
  await select(null)
  expect((await getBindings())[1]).toMatchObject({ filter: all, headers: baseline, paused: false })
  expect(rules[0].condition.tabIds).toEqual([11])
  expect(rules[0].action.requestHeaders?.map((h) => h.header)).toEqual(['x-private'])
  await select(group.id)
  expect((await getBindings())[1].headers[0].value).toBe('edited')
  expect((await getBindings())[1].drafts).toHaveLength(1)
  expect((await snapshot()).presets.find((p) => p.id === group.id)?.headers).toEqual(group.headers)
  expect((await getBindings())[2]).toBeUndefined()
  await request({ type: 'UNDO_SPACE', windowId: 1 })
  expect((await getBindings())[1].headers).toEqual(baseline)
})

it('keeps legacy restrictions intact and only enables a pending group on explicit opt-in', async () => {
  const { headerActions } = await import('../src/ui/headerGroups')
  const rows = [header('x-tt-env', 'pending')]
  await patch(1, { headers: rows, filter: filter() })
  chrome.runtime.sendMessage = vi.fn(async (msg: RuntimeRequest) => ({
    ok: true,
    data: await request(msg),
  })) as unknown as typeof chrome.runtime.sendMessage
  const actions = async () =>
    headerActions((await snapshot()).spaces[0], { current: null }, vi.fn(), (msg) => {
      throw new Error(msg)
    })
  expect((await actions()).enabled).toBe(false)
  await (await actions()).patchBinding({ headers: rows })
  expect(rules).toHaveLength(0)
  await (await actions()).toggle(true)
  expect(rules[0].condition.tabIds).toEqual([11])
  expect(rules[0].condition.requestDomains).toBeUndefined()
  await (await actions()).patchBinding({ filter: filter('a.test') })
  await (await actions()).toggle(false)
  expect(rules).toHaveLength(0)
  await (await actions()).toggle(true)
  expect(rules[0].condition.requestDomains).toEqual(['a.test'])
})

function linkRequest(
  input: object,
  sender: object = { id: 'fixture', url: tabs[0].url, frameId: 0, tab: { ...tabs[0] } }
) {
  return new Promise<Result>((resolve) => listener(input as RuntimeRequest, sender, resolve))
}
const newLink = { type: 'OPEN_SPACE_LINK', url: 'https://a.test/start', active: false }

it('opens a normal link only after the new tab is covered by its own window', async () => {
  await patch(1, { filter: filter('a.test'), headers: [header('x-tt-env', 'a')] })
  await patch(2, { filter: filter('a.test'), headers: [header('x-tt-env', 'b')] })
  const create = vi.spyOn(chrome.tabs, 'create')
  vi.mocked(chrome.tabs.update).mockImplementationOnce(async () => {
    expect(rules.find((r) => r.id === 1)?.condition.tabIds).toEqual([11, 33])
    expect(rules.find((r) => r.id === 2)?.condition.tabIds).toEqual([22])
    return undefined
  })
  const res = await linkRequest({ ...newLink, windowId: 2 })
  expect(res).toEqual({ ok: true })
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ url: 'about:blank', windowId: 1, openerTabId: 11, active: false })
  )
  expect(chrome.tabs.update).toHaveBeenCalledWith(33, { url: newLink.url })
  expect(chrome.tabs.update).toHaveBeenCalledTimes(1)
})

it('lets ordinary links outside a filter open without expanding the filter', async () => {
  await patch(1, { headers: [header('x-tt-env')], filter: filter('api.test') })
  expect((await linkRequest(newLink)).ok).toBe(true)
  expect(chrome.tabs.update).toHaveBeenCalledWith(33, { url: newLink.url })
  expect(rules[0].condition).toMatchObject({ tabIds: [11, 33], requestDomains: ['api.test'] })
  await expect(request({ type: 'CONTROLLED_OPEN', windowId: 1, url: newLink.url })).rejects.toThrow()
  expect(chrome.tabs.update).toHaveBeenCalledTimes(1)
})

it('does not navigate on a failed rule install or when the placeholder has moved', async () => {
  await patch(1, { headers: [header('x-tt-env')], filter: filter('a.test') })
  vi.mocked(chrome.declarativeNetRequest.updateSessionRules).mockRejectedValueOnce(new Error('rejected'))
  expect((await linkRequest(newLink)).ok).toBe(false)
  tabs.pop()
  const getTab = chrome.tabs.get
  vi.spyOn(chrome.tabs, 'get').mockImplementation(async (id) =>
    id === 33 ? { ...(await getTab(id)), windowId: 2 } : getTab(id)
  )
  expect((await linkRequest(newLink)).ok).toBe(false)
  expect(chrome.tabs.update).not.toHaveBeenCalled()
})

it('denies extension UI commands, foreign senders and unsafe URLs from web tabs', async () => {
  await patch(1, { headers: [header('x-tt-env')], filter: filter('a.test') })
  const create = vi.spyOn(chrome.tabs, 'create')
  const source = { id: 'fixture', url: tabs[0].url, frameId: 0, tab: { ...tabs[0] } }
  expect((await linkRequest({ type: 'GET_SNAPSHOT' })).ok).toBe(false)
  expect((await linkRequest({ type: 'UPDATE_BINDING', windowId: 2, patch: { paused: true } })).ok).toBe(false)
  expect((await linkRequest(newLink, { ...source, frameId: 1 })).ok).toBe(false)
  expect((await linkRequest(newLink, { ...source, id: 'other' })).ok).toBe(false)
  for (const url of ['file:///private', 'javascript:void(0)', 'https://user@a.test/', 'relative']) {
    expect((await linkRequest({ ...newLink, url })).ok).toBe(false)
  }
  tabs[0].windowId = 2
  expect((await linkRequest(newLink, source)).ok).toBe(false)
  expect(create).not.toHaveBeenCalled()
})

it('extends only this window, including URL exceptions, then verifies against the browser', async () => {
  await patch(1, {
    headers: [header('x-tt-env', 'a')],
    filter: { ...filter('a.test'), rules: [{ type: 'url', mode: 'exclude', value: '*/skip/*' }] },
  })
  await patch(2, { headers: [header('x-tt-env', 'b')], filter: filter('a.test') })
  const update = vi.mocked(chrome.declarativeNetRequest.updateSessionRules)
  update.mockClear()
  const getAll = vi.spyOn(chrome.windows, 'getAll')
  const newTab = tab(33, 1)
  tabs.push(newTab)
  tabCreated(newTab)
  await snapshot()
  expect(update.mock.invocationCallOrder[0]).toBeLessThan(getAll.mock.invocationCallOrder[0])
  expect(update.mock.calls[0][0].removeRuleIds).toEqual([1, 2])
  expect(update.mock.calls[0][0].addRules?.map((r) => r.action.type)).toEqual(['modifyHeaders', 'allow'])
  expect(update).toHaveBeenCalledTimes(1)
  expect(rules.map((r) => r.condition.tabIds)).toEqual([[22], [11, 33], [11, 33]])
})

it('never uses the first window when a new tab has already moved', async () => {
  await patch(1, { headers: [header('x-tt-env', 'a')], filter: filter('a.test') })
  await patch(2, { headers: [header('x-tt-env', 'b')], filter: filter('a.test') })
  const update = vi.mocked(chrome.declarativeNetRequest.updateSessionRules)
  update.mockClear()
  tabCreated(tab(33, 1))
  tabs.push(tab(33, 2))
  tabAttached()
  await snapshot()
  expect(update).toHaveBeenCalledTimes(1)
  expect(rules.map((r) => r.condition.tabIds)).toEqual([[11], [22, 33]])
})

it('does not intercept when paused or restricted to existing tabs', async () => {
  const rows = [header('x-tt-env')]
  await patch(1, {
    headers: rows,
    filter: { ...filter('a.test'), rules: [{ type: 'tab', mode: 'include', value: '11' }] },
  })
  const extra = tab(33, 1)
  tabs.push(extra)
  const update = vi.mocked(chrome.declarativeNetRequest.updateSessionRules)
  update.mockClear()
  tabCreated(extra)
  await snapshot()
  expect(update).not.toHaveBeenCalled()
  expect((await linkRequest(newLink)).ok).toBe(false)
  expect(read).not.toHaveBeenCalled()
  await patch(1, { filter: filter('a.test') })
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ target: { tabId: 11 }, args: [true] }))
  await patch(1, { paused: true })
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ target: { tabId: 11 }, args: [false] }))
  expect((await linkRequest(newLink)).ok).toBe(false)
  expect(chrome.tabs.update).not.toHaveBeenCalled()
})

it('reconciles after a rejected early rule update without dropping any constraints', async () => {
  await patch(1, { headers: [header('x-tt-env')], filter: filter('a.test') })
  const extra = tab(33, 1)
  tabs.push(extra)
  vi.mocked(chrome.declarativeNetRequest.updateSessionRules).mockRejectedValueOnce(new Error('rejected'))
  tabCreated(extra)
  await snapshot()
  expect(rules).toHaveLength(1)
  expect(rules[0].condition).toMatchObject({ tabIds: [11, 33], requestDomains: ['a.test'] })
})

it('reads stable snapshots without reconciling rules or repainting badges', async () => {
  for (const id of [1, 2]) await patch(id, { filter: filter('a.test'), headers: [header('x-tt-env', String(id))] })
  const get = vi.spyOn(chrome.declarativeNetRequest, 'getSessionRules')
  const update = vi.mocked(chrome.declarativeNetRequest.updateSessionRules)
  const windows = vi.spyOn(chrome.windows, 'getAll')
  vi.clearAllMocks()
  tabs[0].url = 'https://new.test/'
  expect((await snapshot()).spaces[0].activeTabOrigin).toBe('https://new.test')
  expect(windows).toHaveBeenCalledTimes(1)
  expect(get).not.toHaveBeenCalled()
  await patch(1, { headers: [header('x-tt-env', 'new')] })
  expect(get).toHaveBeenCalledTimes(2)
  expect(update).toHaveBeenCalledTimes(1)
  expect(update.mock.calls[0][0]).toEqual({ removeRuleIds: [1], addRules: [expect.objectContaining({ id: 1 })] })
  expect(chrome.action.setBadgeText).not.toHaveBeenCalled()
  expect(chrome.action.setBadgeBackgroundColor).not.toHaveBeenCalled()
  await patch(1, { paused: true })
  expect(chrome.action.setBadgeText).toHaveBeenCalledTimes(1)
  expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ tabId: 11, text: '||' })
  expect(rules.map((r) => r.condition.tabIds)).toEqual([[22]])
})

it('retries a failed badge and catches a missed tab move on the next read', async () => {
  const badge = vi.mocked(chrome.action.setBadgeText)
  badge.mockClear()
  badge.mockRejectedValueOnce(new Error('temporary'))
  await patch(1, { filter: filter('a.test'), headers: [header('x-use-ppe')] })
  await patch(1, { headers: [header('x-use-ppe', '1')] })
  expect(badge).toHaveBeenCalledTimes(2)
  tabs[1].windowId = 1
  await snapshot()
  expect(rules[0].condition.tabIds).toEqual([11, 22])
  expect(badge).toHaveBeenLastCalledWith({ tabId: 22, text: 'CUST' })
})

it('uses the same ID and group as the UI without listing samples or locked windows', async () => {
  await request({ type: 'RENAME_SPACE', windowId: 2, name: 'private' })
  await request({ type: 'SET_SPACE_ACCESS', windowId: 2, allowed: false })
  const list = await agent('spaces.list')
  expect(list).toMatchObject({
    totalOpenSpaces: 2,
    authorizedSpaces: [{ alias: 'Space 1', windowId: 1, group: '默认组' }],
    presets: [],
  })
  expect(JSON.stringify(list)).not.toContain('private')
  await patch(1, { shortName: '2' })
  await expect(agent('headers.get', { space: '2' })).rejects.toMatchObject({ code: 'NEEDS_USER_GRANT' })
  await expect(agent('headers.get', { space: 'Space 1' })).resolves.toMatchObject({ windowId: 1 })
})

it('pauses and resumes with optimistic locking, without changing filters or row selection', async () => {
  const headers = [header('x-use-ppe'), { ...header('x-tt-env'), enabled: false }]
  await patch(1, { headers, filter: filter('a.test') })
  await expect(agent('headers.pause', { paused: true, expectedRev: 1 })).resolves.toMatchObject({
    revision: 2,
    ruleState: 'paused',
  })
  expect(rules).toHaveLength(0)
  await expect(agent('headers.pause', { paused: true, expectedRev: 2 })).resolves.toMatchObject({
    revision: 2,
    unchanged: true,
  })
  await expect(agent('headers.pause', { paused: false, expectedRev: 1 })).rejects.toMatchObject({
    code: 'REVISION_CONFLICT',
  })
  await expect(agent('headers.pause', { paused: 'false' })).rejects.toThrow()
  await expect(agent('headers.pause', { paused: false, expectedRev: 2 })).resolves.toMatchObject({
    ruleState: 'installed',
  })
  expect((await getBindings())[1]).toMatchObject({ headers, filter: filter('a.test') })
  expect(rules[0].action.requestHeaders?.map((r) => r.header)).toEqual(['x-use-ppe'])
  await agent('undo')
  expect(rules).toHaveLength(0)
  await patch(1, { headers: [header('Cookie')] })
  await expect(agent('headers.pause', { paused: false })).rejects.toThrow(/敏感请求头/)
  await patch(1, { headers: [], responseHeaders: [header('x-test')] })
  await expect(agent('headers.pause', { paused: false })).rejects.toThrow()
})

it('agent set updates the winning row and unset removes duplicates without touching unrelated rows', async () => {
  const headers = [
    header('X-TT-Env', 'old'),
    header('x-use-ppe', '1'),
    header('x-tt-env', 'active'),
    { ...header('x-tt-env', 'draft'), enabled: false },
  ]
  await patch(1, { headers, filter: filter('a.test') })
  await agent('headers.set', { headers: [header('X-TT-ENV', 'next')] })
  expect((await getBindings())[1].headers.map((h) => h.value)).toEqual(['old', '1', 'next', 'draft'])
  expect(rules[0].action.requestHeaders?.[0].value).toBe('next')
  await agent('headers.unset', { headers: [{ name: 'X-TT-env' }] })
  expect((await getBindings())[1].headers).toEqual([headers[1]])
  await agent('undo')
  expect((await getBindings())[1].headers[3].enabled).toBe(false)
})

it('keeps Space drafts in both directions when the agent switches groups', async () => {
  await patch(1, { headers: [header('x-tt-env', 'mine')], filter: filter('a.test'), paused: true })
  await request({
    type: 'SAVE_PRESET',
    preset: {
      name: '回归组',
      color: '#000000',
      shortName: 'QA',
      filter: filter('b.test'),
      headers: [header('x-tt-env', 'saved')],
    },
  })
  await agent('headers.use', { preset: 'QA' })
  await agent('headers.set', { headers: [header('x-tt-env', 'edited')] })
  await agent('headers.use', { preset: '默认组' })
  expect((await getBindings())[1]).toMatchObject({
    paused: true,
    filter: filter('a.test'),
    headers: [{ value: 'mine' }],
  })
  await agent('headers.use', { preset: '回归组' })
  expect((await getBindings())[1]).toMatchObject({
    paused: true,
    filter: filter('b.test'),
    headers: [{ value: 'edited' }],
  })
  expect(JSON.stringify(await agent('spaces.list'))).not.toContain('mine')
  expect(rules).toHaveLength(0)
})

it('allows all open Spaces by default and supports locking/unlocking individual Spaces', async () => {
  const disconnect = vi.fn()
  const connectNative = vi.fn(() => ({
    disconnect,
    postMessage: vi.fn(),
    onMessage: { addListener: vi.fn() },
    onDisconnect: { addListener: vi.fn() },
  }))
  Object.assign(chrome.runtime, { connectNative })
  await saveAgentPolicy({ blockedWindowIds: [] })
  const access = (windowId: number, allowed: boolean) => request({ type: 'SET_SPACE_ACCESS', windowId, allowed })
  const initial = await snapshot()
  expect(initial.spaces.map((s) => s.agentAllowed)).toEqual([true, true])
  const locked = await access(2, false)
  expect(locked.agentPolicy).toEqual({ blockedWindowIds: [2], allowedDomains: [] })
  expect(locked.spaces.map((s) => s.agentAllowed)).toEqual([true, false])
  const unlocked = await access(2, true)
  expect(unlocked.agentPolicy.blockedWindowIds).toEqual([])
  expect(unlocked.spaces.map((s) => s.agentAllowed)).toEqual([true, true])
  expect(disconnect).not.toHaveBeenCalled()
})

it('keeps bridge connected when a Space closes and omits host details from UI snapshots', async () => {
  const disconnect = vi.fn()
  let receive!: (msg: unknown) => void
  Object.assign(chrome.runtime, {
    connectNative: () => ({
      postMessage: vi.fn(),
      disconnect,
      onMessage: {
        addListener(fn: typeof receive) {
          receive = fn
        },
      },
      onDisconnect: { addListener: vi.fn() },
    }),
  })
  await request({ type: 'RECONNECT_BRIDGE' })
  receive({ type: 'hello_ack', pid: 777 })
  expect((await snapshot()).bridgeStatus).toEqual({ connected: true, failed: false })
  tabs.shift()
  const next = await snapshot()
  expect(next.agentPolicy).toEqual({ blockedWindowIds: [], allowedDomains: [] })
  expect(next.bridgeStatus.connected).toBe(true)
  expect(disconnect).not.toHaveBeenCalled()
})

it('preserves manual undo without adding a manual switch to Agent activity', async () => {
  const preset = (await snapshot()).presets[0]
  const updated = await request({ type: 'APPLY_PRESET', windowId: 1, presetId: preset.id })
  expect(updated.lastUndoByWindow[1]?.actor).toBe('user')
  expect(updated.auditLog).toEqual([])
})

it('records recent window aliases and non-sensitive header values, never sensitive ones', async () => {
  await request({ type: 'RENAME_SPACE', windowId: 1, name: '结算联调' })
  await request({ type: 'RENAME_SPACE', windowId: 2, name: '回归对照' })
  await patch(1, {
    headers: [
      header('x-tt-env', 'ppe_lane_alpha'),
      header('Authorization', 'Bearer SUPER_SECRET'),
      header('Cookie', 'sid=SECRET_COOKIE'),
      header('x-api-token', 'SECRET_TOKEN'),
    ],
    filter: filter('a.test'),
  })
  const snap = await snapshot()
  expect(snap.recentWindowNames?.slice(0, 2)).toEqual(['回归对照', '结算联调'])
  expect(snap.headerValueHistory?.['x-tt-env']).toContain('ppe_lane_alpha')
  expect(snap.headerValueHistory?.authorization).toBeUndefined()
  expect(snap.headerValueHistory?.cookie).toBeUndefined()
  expect(snap.headerValueHistory?.['x-api-token']).toBeUndefined()
  expect(JSON.stringify(snap.headerValueHistory)).not.toMatch(/SECRET/)
})

it('explains Space rules locally and redacts sensitive request headers and all response headers', async () => {
  await patch(1, {
    headers: [header('x-tt-env', 'ppe_demo'), header('Authorization', 'Bearer SECRET_REQ')],
    responseHeaders: [header('x-resp-debug', 'SECRET_RESP')],
    filter: filter('a.test'),
  })
  const hit = (await agent('headers.explain', { url: 'https://api.a.test/v1', method: 'GET' })) as {
    matched: boolean
    appliedRequestHeaders: Array<{ name: string; value?: string; valueRedacted?: boolean }>
    appliedResponseHeaders: Array<{ name: string; value?: string; valueRedacted?: boolean }>
  }
  expect(hit.matched).toBe(true)
  expect(hit.appliedRequestHeaders).toEqual([
    { name: 'x-tt-env', operation: 'set', value: 'ppe_demo' },
    { name: 'Authorization', operation: 'set', valueRedacted: true },
  ])
  expect(hit.appliedResponseHeaders).toEqual([{ name: 'x-resp-debug', operation: 'set', valueRedacted: true }])
  expect(JSON.stringify(hit)).not.toMatch(/SECRET_REQ|SECRET_RESP/)

  const miss = (await agent('headers.explain', { url: 'https://other.test/v1' })) as {
    matched: boolean
    reasons: string[]
  }
  expect(miss.matched).toBe(false)
  expect(miss.reasons[0]).toContain('other.test')
})

it('supports atomic headers.set with --name and --group while protecting sensitive headers', async () => {
  const res = (await agent('headers.set', {
    headers: [header('x-use-ppe', '1'), header('x-fe-env', 'ppe_1215')],
    name: '1215 工作台修复',
    group: '1215 工作台修复',
  })) as { alias: string; group: string; presetId: string; ruleState: string }
  expect(res).toMatchObject({
    alias: '1215 工作台修复',
    group: '1215 工作台修复',
    ruleState: 'installed',
  })
  const snap = await snapshot()
  expect(snap.spaces[0].name).toBe('1215 工作台修复')
  expect(snap.spaces[0].binding?.presetId).toBe(res.presetId)
  expect(snap.spaces[0].binding?.filter.mode).toBe('all')
  const createdGroup = snap.presets.find((p) => p.id === res.presetId)!
  expect(createdGroup.headers.map((h) => h.name)).toEqual(['x-use-ppe', 'x-fe-env'])
})

it('allows Agent to rename a Space and save allowlisted headers as a named group without leaking protected headers', async () => {
  const renamed = await agent('space.rename', { name: '1215 工作台修复' })
  expect(renamed).toMatchObject({ windowId: 1, alias: '1215 工作台修复' })
  expect((await snapshot()).spaces[0].name).toBe('1215 工作台修复')

  await patch(1, {
    headers: [header('x-use-ppe', '1'), header('x-tt-env', 'ppe_1215'), header('Authorization', 'Bearer SECRET')],
    filter: filter('a.test'),
  })
  const saved = (await agent('groups.save', { name: '1215 工作台修复' })) as {
    group: string
    presetId: string
    savedHeaders: string[]
  }
  expect(saved.group).toBe('1215 工作台修复')
  expect(saved.savedHeaders).toEqual(['x-use-ppe', 'x-tt-env'])
  const snap = await snapshot()
  const createdGroup = snap.presets.find((p) => p.id === saved.presetId)!
  expect(createdGroup.headers.map((h) => h.name)).toEqual(['x-use-ppe', 'x-tt-env'])
  expect(JSON.stringify(createdGroup)).not.toContain('SECRET')
  expect(snap.spaces[0].binding?.presetId).toBe(saved.presetId)
})

it('reuses an existing group with identical headers and filter, and supports deleting non-sensitive groups safely', async () => {
  const first = (await agent('headers.set', {
    headers: [header('x-use-ppe', '1'), header('x-tt-env', 'ppe_canvas')],
    group: 'N2 画布',
  })) as { presetId: string; group: string; reusedGroup: boolean }
  expect(first).toMatchObject({ group: 'N2 画布', reusedGroup: false })

  // Different order + different casing + different requested group name -> reuses N2 画布!
  const second = (await agent('headers.set', {
    space: 2,
    headers: [header('X-TT-ENV', 'ppe_canvas'), header('X-USE-PPE', '1')],
    group: 'N2 10.9% PPE 验收',
  })) as { presetId: string; group: string; reusedGroup: boolean }
  expect(second).toMatchObject({ presetId: first.presetId, group: 'N2 画布', reusedGroup: true })

  // spaces.list exposes non-sensitive enabled headers on presets
  const listed = (await agent('spaces.list')) as {
    presets: Array<{ name: string; headers: Array<{ name: string; value: string }> }>
  }
  expect(listed.presets.filter((p) => p.name.includes('N2'))).toHaveLength(1)
  expect(listed.presets[0].headers).toEqual([
    { name: 'x-use-ppe', value: '1', operation: 'set' },
    { name: 'x-tt-env', value: 'ppe_canvas', operation: 'set' },
  ])

  // Different filter with identical headers surfaces similarGroup hint
  const diffFilter = (await agent('headers.set', {
    space: 2,
    headers: [header('x-use-ppe', '1'), header('x-tt-env', 'ppe_canvas')],
    domains: ['api.example.test'],
    group: 'N2 仅API域',
  })) as { group: string; reusedGroup: boolean; similarGroup?: string }
  expect(diffFilter).toMatchObject({ group: 'N2 仅API域', reusedGroup: false, similarGroup: 'N2 画布' })

  // Deleting an active group detaches presetId while preserving live headers
  const deleted = await agent('groups.delete', { name: 'N2 画布' })
  expect(deleted).toEqual({ deleted: 'N2 画布', presetId: first.presetId })
  const after = await snapshot()
  expect(after.presets.some((p) => p.id === first.presetId)).toBe(false)
  expect(after.spaces[0].binding?.presetId).toBeNull()
  expect(after.spaces[0].binding?.headers.map((h) => h.name)).toEqual(['x-use-ppe', 'x-tt-env'])

  // Protected group with sensitive header cannot be deleted by Agent
  await request({
    type: 'SAVE_PRESET',
    preset: {
      name: '敏感分组',
      color: '#0284c7',
      shortName: 'SEC',
      filter: filter('a.test'),
      headers: [header('Authorization', 'Bearer SECRET')],
    },
  })
  await expect(agent('groups.delete', { name: '敏感分组' })).rejects.toMatchObject({ code: 'SENSITIVE_HEADER_BLOCKED' })
})

it('automatically restores Space bindings, aliases and DNR rules after browser restart with new windowIds', async () => {
  await request({ type: 'RENAME_SPACE', windowId: 1, name: 'N2 画布' })
  await patch(1, { headers: [header('x-use-ppe', '1'), header('x-tt-env', 'ppe_canvas')], filter: filter('a.test') })
  expect(rules).toHaveLength(1)

  // Simulate Ego Lite restart: session storage & DNR rules wiped, and restored Space gets brand new windowId 901 & tabId 911
  await chrome.storage.session.clear()
  rules = []
  tabs.splice(0, tabs.length, { id: 911, windowId: 901, url: 'https://a.test/path', active: true })

  const restored = await snapshot()
  expect(restored.spaces[0].windowId).toBe(901)
  expect(restored.spaces[0].name).toBe('N2 画布')
  expect(restored.spaces[0].binding?.headers.map((h) => h.value)).toEqual(['1', 'ppe_canvas'])
  expect(restored.spaces[0].ruleInstalled).toBe(true)
  expect(rules).toHaveLength(1)
  expect(rules[0].condition.tabIds).toEqual([911])

  // Explicit user unbind clears persisted record so it does not zombie-resurrect on next restart
  await request({ type: 'UNBIND_SPACE', windowId: 901 })
  await request({ type: 'RENAME_SPACE', windowId: 901, name: '' })
  await chrome.storage.session.clear()
  rules = []
  const afterClear = await snapshot()
  expect(afterClear.spaces[0].binding).toBeNull()
  expect(rules).toHaveLength(0)
})
