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
  const res = await new Promise<Result>((resolve) => listener(msg, {}, resolve))
  if (!res.ok) throw new Error(res.error)
  return res.data as T
}
const patch = (windowId: number, patch: Partial<SpaceBinding>) => request({ type: 'UPDATE_BINDING', windowId, patch })
const snapshot = () => request({ type: 'GET_SNAPSHOT' })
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
      onCreated: event,
      onRemoved: event,
      onAttached: event,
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
  await saveAgentPolicy({ enabled: true, allowedWindowIds: [1] })
  const initial = await snapshot()
  // Mirror the live service worker's storage-backed window lookup.
  bridge = new NativeBridgeController({
    getSpaces: async () => {
      const bindings = await getBindings()
      const names = await getWindowNames()
      return initial.spaces.map((s) => ({
        ...s,
        name: names[s.windowId] || s.name,
        binding: bindings[s.windowId] || null,
      }))
    },
    syncRules: scheduleSync,
    notifyUi: () => {},
  })
})

it('denies foreign tabs before reading storage or cookies', async () => {
  await expect(agent('site.summary', { tabId: 22 })).rejects.toThrow()
  expect(read).not.toHaveBeenCalled()
  expect(chrome.cookies.getAll).not.toHaveBeenCalled()
})
it('discards a result if the tab moved during collection', async () => {
  read.mockImplementationOnce(async () => {
    tabs[0].windowId = 2
    return []
  })
  await expect(agent('site.summary')).rejects.toThrow()
})
it('returns only storage metadata, including when values are nested', async () => {
  const result = await agent('site.summary')
  expect(result).toMatchObject({ localStorageKeys: [{ key: 'user', size: 25 }] })
  expect(JSON.stringify(result)).not.toMatch(/MARKER|valuePreview/)
})
it('filters non-allowlisted values on both read surfaces', async () => {
  await patch(1, { headers: [header('x-private', 'MARKER')] })
  for (const cmd of ['spaces.list', 'headers.get']) expect(JSON.stringify(await agent(cmd))).not.toContain('MARKER')
})
it('treats empty header lists as deny-all', async () => {
  await saveAgentPolicy({ allowedHeaders: [] })
  await expect(agent('headers.set', { headers: [header('x-tt-env')] })).rejects.toThrow()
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
it('only undoes the latest agent edit with current grants', async () => {
  await patch(1, { headers: [header('x-private')] })
  await patch(1, { headers: [] })
  await expect(agent('undo')).rejects.toThrow()
  const first = (await agent('headers.set', { headers: [header('x-tt-env')] })) as { undoId: string }
  await agent('headers.set', { headers: [header('x-use-ppe')] })
  await expect(agent('undo', { undoId: first.undoId })).rejects.toThrow()
  await saveAgentPolicy({ allowedHeaders: ['x-tt-env'] })
  await expect(agent('undo')).rejects.toThrow()
})
it('grants expire on close and on session reset, including legacy grants', async () => {
  await chrome.storage.local.set({ [STORAGE_KEYS.AGENT_POLICY]: { enabled: true, allowedWindowIds: [1, 2] } })
  tabs.shift()
  await snapshot()
  expect((await getAgentPolicy()).allowedWindowIds).toEqual([])
  await saveAgentPolicy({ enabled: true, allowedWindowIds: [2] })
  await chrome.storage.session.clear()
  expect(await getAgentPolicy()).toMatchObject({ allowedWindowIds: [], enabled: false })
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

it('keeps custom window names when unbinding and never activates headers by renaming', async () => {
  const named = await request({ type: 'RENAME_SPACE', windowId: 1, name: '结算联调' })
  expect(named.spaces[0].name).toBe('结算联调')
  expect(named.spaces[0].binding).toBeNull()
  await expect(agent('spaces.list')).resolves.toMatchObject({ authorizedSpaces: [{ windowId: 1, alias: '结算联调' }] })
  await expect(agent('headers.get', { space: '结算联调' })).resolves.toMatchObject({ windowId: 1, alias: '结算联调' })
  await expect(request({ type: 'RENAME_SPACE', windowId: 2, name: '结算联调' })).rejects.toThrow(/已在其他窗口/)
  await request({ type: 'RENAME_SPACE', windowId: 2, name: '未授权' })
  await expect(agent('headers.get', { space: '未授权' })).rejects.toThrow(/未授权/)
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

it('retains checked and unchecked rows in a window, and restores only saved presets after restarting', async () => {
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
  expect((await snapshot()).spaces.every((s) => !s.binding)).toBe(true)
  expect(rules).toHaveLength(0)
  await request({ type: 'APPLY_PRESET', windowId: 2, presetId })
  expect((await getBindings())[2]).toMatchObject({ headers, filter: filter('a.test') })
  expect(rules).toHaveLength(1)
  expect(rules[0].condition.tabIds).toEqual([22])
  expect(rules[0].action.requestHeaders?.map((h) => h.header)).toEqual(['x-first', 'x-third'])
})

it('switches local Header edits without resetting the Space checkbox or leaking inactive rows', async () => {
  const { switchGroupPatch } = await import('../src/ui/headerGroups')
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
