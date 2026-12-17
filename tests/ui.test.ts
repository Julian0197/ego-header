import { act, createElement, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { SiteDataPanel } from '../src/ui/components/SiteDataPanel'
import { HeaderEditor, type HeaderEditorHandle } from '../src/ui/components/HeaderEditor'
import type { SpaceSummary } from '../src/shared/types'
import { useEgoHeader } from '../src/ui/hooks/useEgoHeader'
import { DEFAULT_PRESETS } from '../src/shared/constants'

const container = document.createElement('div')
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  root = createRoot(container)
  document.body.append(container)
})
afterEach(async () => {
  await act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('ignores the initial tab from another window and discards late responses', async () => {
  const space = (windowId: number) =>
    ({
      windowId,
      activeTabId: windowId * 10,
      tabs: [
        { id: windowId * 10, windowId, origin: null },
        { id: windowId * 10 + 1, windowId, title: 'Fixture', origin: 'https://a.test' },
      ],
    }) as SpaceSummary
  const spaces = [space(1), space(2)]
  let finish!: (value: unknown) => void
  const snapshot = (tabId: number) => ({
    ok: true,
    data: {
      tabId,
      windowId: Math.floor(tabId / 10),
      origin: 'https://a.test',
      cookies: [
        { key: 'id', name: 'tab-' + tabId, value: 'test', domain: 'a.test', session: false },
        { key: 'short', name: 'short', value: 'demo', domain: 'a.test', session: true },
      ],
      localStorage: [],
      sessionStorage: [],
    },
  })
  const sendMessage = vi.fn(({ tabId }) =>
    tabId === 11
      ? new Promise((resolve) => {
          finish = resolve
        })
      : Promise.resolve(snapshot(tabId))
  )
  vi.stubGlobal('chrome', { runtime: { sendMessage } })
  for (const space of spaces)
    await act(async () => {
      root.render(createElement(SiteDataPanel, { space, allSpaces: spaces, initialTabId: 11 }))
    })
  await act(async () => finish(snapshot(11)))
  expect(sendMessage.mock.calls.map(([m]) => m.tabId)).toEqual([11, 21])
  expect(container.textContent).toContain('tab-21')
  expect(container.textContent).not.toContain('tab-11')
  expect(container.textContent).toContain('其他 Space')
  expect(container.textContent).toContain('只看临时 Cookie')
  await act(async () => container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
  expect(container.textContent).not.toContain('tab-21')
  expect(container.textContent).toContain('short')
  expect(sendMessage).toHaveBeenCalledTimes(2)
})

function editValue(value = 'draft') {
  const input = container.querySelectorAll<HTMLInputElement>('input[placeholder="Value"]')[1]
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

it('labels each field without rendering a colon between the name and value', async () => {
  const headers = [{ id: 'a', operation: 'set' as const, enabled: true, name: 'x-route', value: 'a:b' }]
  await act(() => root.render(createElement(HeaderEditor, { headers, onChange: vi.fn(), compact: true })))
  expect(container.querySelector<HTMLInputElement>('[aria-label="第 1 行请求头名称"]')?.value).toBe('x-route')
  expect(container.querySelector<HTMLInputElement>('[aria-label="第 1 行请求头值"]')?.value).toBe('a:b')
  expect(container.textContent).not.toContain(':')
})

it('drops pending header writes when another preset replaces the rows', async () => {
  vi.useFakeTimers()
  const onChange = vi.fn()
  const render = (index: number) =>
    act(() => root.render(createElement(HeaderEditor, { headers: DEFAULT_PRESETS[index].headers, onChange })))
  await render(0)
  await act(editValue)
  await render(1)
  await act(() => {
    vi.advanceTimersByTime(300)
  })
  expect(onChange).not.toHaveBeenCalled()
})
it('flushes the last edit before a dependent action and only once', async () => {
  vi.useFakeTimers()
  const onChange = vi.fn(async () => true)
  const ref = createRef<HeaderEditorHandle>()
  await act(() => root.render(createElement(HeaderEditor, { headers: DEFAULT_PRESETS[0].headers, onChange, ref })))
  await act(editValue)
  await act(async () => {
    await ref.current?.flush()
  })
  expect(onChange).toHaveBeenCalledTimes(1)
  await act(() => {
    vi.advanceTimersByTime(300)
  })
  expect(onChange).toHaveBeenCalledTimes(1)
})

it('keeps typing that occurred while the previous edit was still being saved', async () => {
  vi.useFakeTimers()
  const onChange = vi.fn(async (_headers: (typeof DEFAULT_PRESETS)[0]['headers']) => true)
  const render = (headers: (typeof DEFAULT_PRESETS)[0]['headers']) =>
    act(() => root.render(createElement(HeaderEditor, { headers, onChange })))
  await render(DEFAULT_PRESETS[0].headers)
  await act(editValue)
  await act(() => {
    vi.advanceTimersByTime(260)
  })
  const first = onChange.mock.calls[0][0]
  await act(() => editValue('latest'))
  await render(first)
  await act(() => {
    vi.advanceTimersByTime(260)
  })
  expect(onChange.mock.calls.at(-1)?.[0][1].value).toEqual('latest')
})

it('remembers Header rows and their individual checks when the whole Space is unchecked', async () => {
  const { PopupApp } = await import('../src/ui/popup/PopupApp')
  let binding: SpaceSummary['binding'] = null
  const create = vi.fn()
  const runtime = {
    getURL: (url: string) => url,
    onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    sendMessage: vi.fn(async (m) => {
      if (m.type === 'UPDATE_BINDING') {
        binding = {
          windowId: 5,
          presetId: null,
          headers: [],
          filter: { mode: 'domains', domains: [] },
          paused: false,
          ...binding,
          ...m.patch,
        }
      }
      const snapshot = {
        currentWindowId: 5,
        presets: DEFAULT_PRESETS,
        lastUndoByWindow: {},
        spaces: [{ windowId: 5, name: 'api.test', pageTitle: '财务工作台', tabCount: 1, tabs: [], binding }],
      }
      return { ok: true, data: m.type === 'UPDATE_BINDING' ? { snapshot } : snapshot }
    }),
  }
  vi.stubGlobal('chrome', { runtime, tabs: { create, query: async () => [{ id: 1, windowId: 5 }] } })
  await act(async () => root.render(createElement(PopupApp)))
  const button = (name: string) =>
    Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(name))!
  expect(container.textContent).toContain('Space 5')
  expect(button('刷新当前页')).toBeDefined()
  expect(button('带规则开新页')).toBeUndefined()
  expect(container.textContent).not.toMatch(/示例|PPE|关闭|暂停|预设|生效范围|待配域名|api.test|财务工作台/)
  expect(container.querySelector('select')).toBeNull()
  await act(async () => button('导入').click())
  expect(create).toHaveBeenCalledWith({ url: 'dashboard.html?windowId=5&action=import' })
  const enabled = () => container.querySelector<HTMLInputElement>('input[aria-label="启用 Header"]')!
  await act(async () => button('批量粘贴').click())
  const area = container.querySelector('textarea')!
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'x-first: a:b\nx-last: b')
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => button('解析并添加').click())
  expect(binding).toMatchObject({ filter: { mode: 'all', domains: [] } })
  await act(async () => container.querySelector<HTMLInputElement>('input[aria-label="启用 x-first"]')!.click())
  await act(() => editValue('typing'))
  await act(async () => enabled().click())
  expect(enabled().checked).toBe(false)
  expect(binding).toMatchObject({
    paused: true,
    headers: [
      { name: 'x-first', value: 'a:b', enabled: false },
      { name: 'x-last', value: 'typing', enabled: true },
    ],
  })
  expect(container.querySelectorAll('input[placeholder="Value"]')).toHaveLength(2)
  await act(async () => enabled().click())
  expect(binding).toMatchObject({
    paused: false,
    headers: [
      { name: 'x-first', value: 'a:b', enabled: false },
      { name: 'x-last', value: 'typing', enabled: true },
    ],
  })
  expect(runtime.sendMessage.mock.calls.some(([m]) => m.type === 'APPLY_PRESET' || m.type === 'UNBIND_SPACE')).toBe(
    false
  )
})

it('writes the last header edit on pagehide without resubmitting an earlier change', async () => {
  vi.useFakeTimers()
  const onChange = vi.fn(async () => true)
  await act(() => root.render(createElement(HeaderEditor, { headers: DEFAULT_PRESETS[0].headers, onChange })))
  await act(editValue)
  await act(async () => {
    window.dispatchEvent(new Event('pagehide'))
  })
  expect(onChange).toHaveBeenCalledWith([DEFAULT_PRESETS[0].headers[0], expect.objectContaining({ value: 'draft' })])
  await act(() => {
    vi.advanceTimersByTime(300)
  })
  expect(onChange).toHaveBeenCalledTimes(1)
})

it('previews pasted ModHeader profiles without showing raw values or activating them', async () => {
  const { ImportDialog } = await import('../src/ui/dashboard/ImportDialog')
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { value: vi.fn(), configurable: true })
  onTestFinished(() => {
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  })
  const sendMessage = vi.fn(async () => ({ ok: true, data: {} }))
  vi.stubGlobal('chrome', { runtime: { sendMessage } })
  const onImported = vi.fn()
  await act(() => root.render(createElement(ImportDialog, { onImported, onCancel: vi.fn() })))
  const click = async (label: string) => {
    const button = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes(label))!
    await act(async () => button.click())
  }
  const paste = async (value: string) => {
    const area = container.querySelector('textarea')!
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, value)
      area.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click('预览')
  }
  await paste('{')
  expect(container.textContent).toContain('JSON 解析失败')
  const rules = [
    { name: 'x-a', value: 'one' },
    { name: 'Authorization', value: 'PRIVATE_MARKER', enabled: false },
  ]
  const profile = { name: 'Fixture', sections: { request: { rules } }, filters: [] }
  await paste(JSON.stringify({ modheader: 2, profiles: [profile] }))
  expect(container.textContent).toContain('Fixture')
  expect(container.textContent).toContain('勾选 1/2')
  expect(container.textContent).toContain('全部站点')
  expect(container.textContent).not.toContain('PRIVATE_MARKER')
  expect(sendMessage).not.toHaveBeenCalled()
  await click('确认导入')
  expect(sendMessage).toHaveBeenCalledTimes(1)
  expect(sendMessage).toHaveBeenCalledWith({
    type: 'IMPORT_PRESETS',
    presets: [
      expect.objectContaining({
        headers: [expect.objectContaining({ enabled: true }), expect.objectContaining({ enabled: false })],
      }),
    ],
  })
  expect(onImported).toHaveBeenCalledTimes(1)
})

it('saves the flushed selection including disabled rows and leaves the original preset untouched', async () => {
  const { SavePresetForm } = await import('../src/ui/components/SavePresetForm')
  const preset = DEFAULT_PRESETS[0]
  const binding = {
    ...preset,
    windowId: 5,
    presetId: preset.id,
    alias: '',
    paused: false,
    revision: 1,
    updatedBy: 'user' as const,
  }
  const headers = [preset.headers[0], { ...preset.headers[1], value: 'new', enabled: false }]
  let flushed = false
  const editor = {
    current: {
      flush: async () => {
        flushed = true
        return true
      },
      cancel: vi.fn(),
    },
  }
  const sendMessage = vi.fn(async () => ({
    ok: true,
    data: { spaces: [{ windowId: 5, binding: { ...binding, headers: flushed ? headers : binding.headers } }] },
  }))
  vi.stubGlobal('chrome', { runtime: { sendMessage } })
  const onSaved = vi.fn()
  await act(() => root.render(createElement(SavePresetForm, { binding, preset, editor, onSaved, onCancel: vi.fn() })))
  const input = container.querySelector('input')!
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'My selection')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => container.querySelector<HTMLButtonElement>('button[type=submit]')!.click())
  expect(sendMessage).toHaveBeenCalledTimes(2)
  expect(sendMessage).toHaveBeenLastCalledWith({
    type: 'SAVE_PRESET',
    preset: expect.objectContaining({ name: 'My selection', id: undefined, headers, filter: preset.filter }),
  })
  expect(onSaved).toHaveBeenCalledOnce()
})

it('shows a named Space without page details and identifies its ID when switching', async () => {
  const { WindowLabel } = await import('../src/ui/components/WindowLabel')
  const space = {
    windowId: 42,
    name: '结算',
    customName: '结算',
    pageHost: 'test.local',
    pageTitle: 'Example',
  } as SpaceSummary
  const sendMessage = vi.fn(async () => ({ ok: true, data: {} }))
  const onError = vi.fn()
  vi.stubGlobal('chrome', { runtime: { sendMessage } })
  await act(() =>
    root.render(
      createElement(WindowLabel, {
        space,
        spaces: [space, { windowId: 43 } as SpaceSummary],
        currentId: 42,
        onSaved: vi.fn(),
        onError,
      })
    )
  )
  expect(container.querySelector('span')?.textContent).toBe('结算')
  expect(container.textContent).not.toContain('Example')
  const picker = container.querySelector<HTMLButtonElement>('[aria-label="切换窗口"]')!
  await act(async () => picker.click())
  expect(document.querySelector('[role=option]')?.textContent).toContain('42')
  await act(async () => {
    picker.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  expect(document.querySelector('[role=listbox]')).toBeNull()
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label=重命名窗口]')!.click())
  const input = container.querySelector('input')!
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => input.blur())
  expect(sendMessage).toHaveBeenCalledWith({ type: 'RENAME_SPACE', windowId: 42, name: '' })
})

it('starts sensitive bulk entries unchecked when a new manual group applies across the Space', async () => {
  const onChange = vi.fn(async () => true)
  await act(() => root.render(createElement(HeaderEditor, { headers: [], isAllDomains: true, onChange })))
  const click = async (name: string) =>
    act(async () =>
      Array.from(container.querySelectorAll('button'))
        .find((b) => b.textContent?.includes(name))!
        .click()
    )
  await click('批量粘贴')
  const area = container.querySelector('textarea')!
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      area,
      'x-use-ppe: 1\nAuthorization: demo\nCookie: test'
    )
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click('解析并添加')
  expect(onChange).toHaveBeenCalledWith([
    expect.objectContaining({ enabled: true }),
    expect.objectContaining({ enabled: false }),
    expect.objectContaining({ enabled: false }),
  ])
})

it('uses a keyboard-accessible dropdown and selects a different window with Enter', async () => {
  const { Dropdown } = await import('../src/ui/components/Dropdown')
  const onChange = vi.fn()
  await act(() =>
    root.render(
      createElement(Dropdown, {
        label: '窗口',
        value: 'a',
        options: [
          { value: 'a', label: 'A' },
          { value: 'b', label: 'B' },
        ],
        onChange,
      })
    )
  )
  const button = container.querySelector('button')!
  await act(async () => button.click())
  for (const key of ['ArrowDown', 'Enter'])
    await act(async () => {
      button.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    })
  expect(onChange).toHaveBeenCalledWith('b')
  expect(button.getAttribute('aria-expanded')).toBe('false')
})

it('creates a named, empty group from the popup and preserves pending edits, filters and pause when switching back', async () => {
  const { PopupApp } = await import('../src/ui/popup/PopupApp')
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { value: vi.fn(), configurable: true })
  onTestFinished(() => {
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  })
  const { headers, color, shortName } = DEFAULT_PRESETS[0]
  const saved = [...DEFAULT_PRESETS]
  const original = {
    windowId: 5,
    presetId: null,
    paused: true,
    headers,
    color,
    shortName,
    filter: { mode: 'domains', domains: ['example.test'] },
    responseHeaders: [{ id: 'resp', enabled: true, operation: 'set', name: 'x-example', value: 'test' }],
  }
  let binding = original
  const sendMessage = vi.fn(async (m) => {
    if (m.type === 'UPDATE_BINDING') binding = { ...binding, ...m.patch }
    if (m.type === 'SAVE_PRESET') saved.push({ ...m.preset, updatedAt: 1 })
    const snapshot = {
      currentWindowId: 5,
      presets: [...saved],
      lastUndoByWindow: {},
      spaces: [{ windowId: 5, tabs: [], binding }],
    }
    return { ok: true, data: m.type === 'UPDATE_BINDING' ? { snapshot } : snapshot }
  })
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, onMessage: { addListener: vi.fn(), removeListener: vi.fn() } },
    tabs: { query: async () => [{ windowId: 5, id: 1 }] },
  })
  await act(async () => root.render(createElement(PopupApp)))
  const click = async (el: Element | null) => act(async () => (el as HTMLElement).click())
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!
  const create = () => container.querySelector('button[aria-label="新建组"]')
  const picker = () => container.querySelector('[aria-label="切换 Header 组"]')
  const fill = async (value: string) =>
    act(() => {
      const input = container.querySelector('input[aria-label="组名称"]')!
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  expect(create()).toBeTruthy()
  await click(create())
  await click(button('取消'))
  expect(saved).toHaveLength(2)
  await act(() => editValue('latest'))
  await click(create())
  expect(button('创建并切换').disabled).toBe(true)
  await fill('  回归  ')
  await click(button('创建并切换'))
  const group = saved.at(-1)!
  expect(group).toMatchObject({ name: '回归', headers: [], responseHeaders: [], filter: { mode: 'all', domains: [] } })
  expect(group).not.toHaveProperty('drafts')
  expect(binding).toMatchObject({
    presetId: group.id,
    paused: true,
    headers: [],
    responseHeaders: [],
    filter: { mode: 'all', domains: [] },
  })
  expect(picker()?.textContent).toBe('回归')
  await click(picker())
  const item = (text: string) =>
    [...document.querySelectorAll('[role=option]')].find((o) => o.textContent?.includes(text))!
  await click(item('新建组'))
  await fill('回归')
  await click(button('创建并切换'))
  expect(container.querySelector('[role=alert]')?.textContent).toContain('已存在')
  expect(saved).toHaveLength(3)
  await click(button('取消'))
  await click(picker())
  await click(item('默认组'))
  expect(binding).toMatchObject({ ...original, headers: [headers[0], { ...headers[1], value: 'latest' }] })
})

it('waits for the popup context and coalesces state broadcasts without dropping the final refresh', async () => {
  let notify!: (message: { type: string }) => void
  const reads: Array<(value: unknown) => void> = []
  const sendMessage = vi.fn(() => new Promise((resolve) => reads.push(resolve)))
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage,
      onMessage: {
        addListener: (fn: typeof notify) => {
          notify = fn
        },
        removeListener: vi.fn(),
      },
    },
  })
  function Panel({ id }: { id: number | null }) {
    const state = useEgoHeader(id === null ? null : { windowId: id })
    return String(state.snapshot?.currentWindowId ?? '')
  }
  const render = (id: number | null) =>
    act(async () => {
      root.render(createElement(Panel, { id }))
    })
  await render(null)
  expect(sendMessage).not.toHaveBeenCalled()
  await render(1)
  for (let i = 0; i < 12; i++) notify({ type: 'EGOHEADER_STATE_UPDATED' })
  expect(sendMessage).toHaveBeenCalledTimes(1)
  const answer = (idx: number, windowId: number) =>
    act(async () => {
      reads[idx]({ ok: true, data: { currentWindowId: windowId } })
    })
  await answer(0, 1)
  expect(sendMessage).toHaveBeenCalledTimes(2)
  await render(2)
  await answer(2, 2)
  await answer(1, 1)
  expect(container.textContent).toBe('2')
  expect(sendMessage).toHaveBeenCalledTimes(3)
})

async function dashboard(search = '?windowId=1') {
  const { DashboardApp } = await import('../src/ui/dashboard/DashboardApp')
  const previous = window.location.href
  history.replaceState(null, '', '/dashboard.html' + search)
  onTestFinished(() => history.replaceState(null, '', previous))
  const group = { ...DEFAULT_PRESETS[0], id: 'work', name: '联调组', updatedAt: 1 }
  const spaces = [1, 2, 3, 4].map((windowId) => ({
    windowId,
    customName: '窗口' + windowId,
    tabCount: 1,
    tabs: [],
    agentAllowed: false,
    binding:
      windowId === 3
        ? null
        : {
            ...group,
            windowId,
            presetId: group.id,
            paused: windowId === 2,
            filter: { mode: 'all', domains: [] },
            headers: [
              { id: 'h', name: 'x-fe-env', value: 'lane-' + windowId, enabled: true, operation: 'set' },
              { id: 'c', name: 'Cookie', value: 'PRIVATE', enabled: false, operation: 'set' },
            ],
          },
  }))
  const snapshot = {
    currentWindowId: 1,
    spaces,
    lastUndoByWindow: {},
    presets: [group],
    agentPolicy: { enabled: false, allowedHeaders: ['x-tt-env'], allowedWindowIds: [] },
    bridgeStatus: { connected: false },
    auditLog: [],
  }
  const sendMessage = vi.fn(async (_msg: { type: string }) => ({ ok: true, data: snapshot }))
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage,
      getManifest: () => ({ version: '0.2.0' }),
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  })
  await act(async () => root.render(createElement(DashboardApp)))
  return sendMessage
}

it('keeps one Header switch and one group picker when changing Space repeatedly', async () => {
  await dashboard()
  for (const id of [2, 4, 3, 1, 4, 2, 1]) {
    const button = Array.from(container.querySelectorAll<HTMLButtonElement>('aside button')).find((b) =>
      b.textContent?.includes('窗口' + id)
    )!
    await act(async () => button.click())
    const switches = container.querySelectorAll<HTMLInputElement>('input[aria-label="启用 Header"]')
    expect(switches).toHaveLength(1)
    expect(switches[0].checked).toBe(id !== 2)
    expect(container.querySelectorAll('[aria-label="切换 Header 组"]')).toHaveLength(1)
    expect(container.querySelector<HTMLInputElement>('input[placeholder="Value"]')?.value ?? '').toBe(
      id === 3 ? '' : 'lane-' + id
    )
  }
})

it('lists every Space with header names only, and opens the requested editor', async () => {
  const send = await dashboard('')
  const main = container.querySelector('main')!
  expect(main.textContent).toContain('Space 总览')
  const preview = container.querySelector<HTMLDetailsElement>('aside details')!
  await act(async () => preview.querySelector('summary')!.click())
  expect(preview.open).toBe(true)
  expect(preview.textContent).toContain('x-use-ppe')
  expect(send).toHaveBeenCalledTimes(1)
  expect(main.querySelectorAll('[role=switch]')).toHaveLength(4)
  expect(main.textContent).toContain('x-fe-env')
  expect(main.textContent).toContain('暂无 Header')
  expect(container.textContent).not.toMatch(/复制给 Agent|MCP|Native Host|桥接|CLI|PRIVATE|lane-/)
  await act(async () =>
    main.querySelector<HTMLButtonElement>('[aria-label="允许 Agent 操作 窗口2 · Space 2"]')!.click()
  )
  expect(send).toHaveBeenLastCalledWith({ type: 'SET_SPACE_ACCESS', windowId: 2, allowed: true })
  await act(async () => main.querySelector<HTMLButtonElement>('[aria-label="编辑 窗口4 · Space 4"]')!.click())
  expect(main.querySelector<HTMLInputElement>('input[placeholder="Value"]')!.value).toBe('lane-4')
  expect(main.querySelectorAll('input[aria-label="启用 Header"]')).toHaveLength(1)
  await act(async () =>
    Array.from(container.querySelectorAll<HTMLButtonElement>('aside button'))
      .find((b) => b.textContent?.includes('全部 Space'))!
      .click()
  )
  expect(main.querySelectorAll('[role=switch]')).toHaveLength(4)
})

it('redirects old Agent links to the overview cleanly', async () => {
  await dashboard('?view=agent&windowId=1')
  expect(container.querySelector('main')?.textContent).toContain('Space 总览')
  expect(container.querySelector('main')?.textContent).not.toContain('Agent 可读写的请求头')
})

it('renders Chrome window terminology when windowTerm is 窗口 and allows toggling it', async () => {
  const { DashboardApp } = await import('../src/ui/dashboard/DashboardApp')
  const previous = window.location.href
  history.replaceState(null, '', '/dashboard.html')
  onTestFinished(() => history.replaceState(null, '', previous))
  const snapshot = {
    currentWindowId: 7,
    windowTerm: '窗口' as const,
    spaces: [{ windowId: 7, name: '窗口 7', tabCount: 1, tabs: [], agentAllowed: false, binding: null }],
    lastUndoByWindow: {},
    presets: [],
    agentPolicy: { enabled: false, allowedHeaders: ['x-tt-env'], allowedWindowIds: [] },
    bridgeStatus: { connected: false, failed: false },
    auditLog: [],
    syncError: null,
  }
  const sendMessage = vi.fn(async () => ({ ok: true, data: snapshot }))
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage,
      getManifest: () => ({ version: '0.2.0' }),
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  })
  await act(async () => root.render(createElement(DashboardApp)))
  expect(container.textContent).toContain('全部窗口')
  expect(container.textContent).toContain('窗口总览')
  expect(container.textContent).toContain('窗口 7')
  const toggleBtn = container.querySelector<HTMLButtonElement>('[aria-label="切换 Space 或窗口称呼"]')!
  await act(async () => toggleBtn.click())
  expect(sendMessage).toHaveBeenLastCalledWith({ type: 'SET_WINDOW_TERM', term: 'Space' })
})

it('toggles current Space Agent access from the popup and flags Agent edits on undo', async () => {
  const { PopupApp } = await import('../src/ui/popup/PopupApp')
  let allowed = false
  const sendMessage = vi.fn(async (m) => {
    if (m.type === 'SET_SPACE_ACCESS') allowed = m.allowed
    return {
      ok: true,
      data: {
        currentWindowId: 5,
        windowTerm: '窗口',
        presets: [],
        agentPolicy: { enabled: allowed, allowedHeaders: ['x-tt-env'], allowedWindowIds: allowed ? [5] : [] },
        bridgeStatus: { connected: allowed, failed: false },
        auditLog: [],
        syncError: null,
        lastUndoByWindow: {
          5: {
            id: 'u1',
            windowId: 5,
            actor: 'agent',
            summary: '设置 x-tt-env=ppe_demo',
            prevBinding: null,
            prevRevision: 0,
            appliedRevision: 1,
            createdAt: 1,
          },
        },
        spaces: [
          {
            windowId: 5,
            name: '窗口 5',
            tabCount: 1,
            tabs: [],
            agentAllowed: allowed,
            binding: {
              windowId: 5,
              alias: '',
              presetId: null,
              shortName: 'CUST',
              color: '#345bd2',
              paused: false,
              headers: [{ id: 'h1', enabled: true, name: 'x-tt-env', value: 'ppe_demo', operation: 'set' }],
              filter: { mode: 'all', domains: [] },
              revision: 1,
              updatedAt: 1,
              updatedBy: 'agent',
            },
          },
        ],
      },
    }
  })
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, onMessage: { addListener: vi.fn(), removeListener: vi.fn() } },
    tabs: { query: async () => [{ id: 1, windowId: 5 }] },
  })
  await act(async () => root.render(createElement(PopupApp)))
  const toggle = () => container.querySelector<HTMLButtonElement>('button[aria-label$="Agent 操作此窗口"]')!
  expect(toggle().getAttribute('aria-pressed')).toBe('false')
  expect(container.textContent).toContain('撤销 Agent 修改')
  await act(async () => toggle().click())
  expect(sendMessage).toHaveBeenLastCalledWith({ type: 'SET_SPACE_ACCESS', windowId: 5, allowed: true })
  expect(toggle().getAttribute('aria-pressed')).toBe('true')
  expect(toggle().getAttribute('aria-label')).toBe('取消 Agent 操作此窗口')
})

it('shows Agent edit provenance in Dashboard Headers and setup guidance when bridge connection fails', async () => {
  const { DashboardApp } = await import('../src/ui/dashboard/DashboardApp')
  const previous = window.location.href
  history.replaceState(null, '', '/dashboard.html?windowId=1&view=headers')
  onTestFinished(() => history.replaceState(null, '', previous))
  const snapshot = {
    currentWindowId: 1,
    windowTerm: 'Space' as const,
    presets: [],
    agentPolicy: { enabled: true, allowedHeaders: ['x-use-ppe', 'x-tt-env'], allowedWindowIds: [1] },
    bridgeStatus: { connected: false, failed: true },
    auditLog: [],
    syncError: null,
    lastUndoByWindow: {
      1: {
        id: 'u-agent',
        windowId: 1,
        actor: 'agent' as const,
        summary: '设置 x-tt-env=ppe_a',
        prevBinding: null,
        prevRevision: 0,
        appliedRevision: 1,
        createdAt: 1,
      },
    },
    spaces: [
      {
        windowId: 1,
        name: 'Space 1',
        tabCount: 1,
        tabs: [],
        agentAllowed: true,
        binding: {
          windowId: 1,
          alias: '',
          presetId: null,
          shortName: 'CUST',
          color: '#345bd2',
          paused: false,
          headers: [{ id: 'h1', enabled: true, name: 'x-tt-env', value: 'ppe_a', operation: 'set' }],
          filter: { mode: 'all', domains: [] },
          revision: 1,
          updatedAt: 1,
          updatedBy: 'agent' as const,
        },
      },
    ],
  }
  const sendMessage = vi.fn(async () => ({ ok: true, data: snapshot }))
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage,
      getManifest: () => ({ version: '0.2.0' }),
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  })
  await act(async () => root.render(createElement(DashboardApp)))
  expect(container.textContent).toContain('由 Agent 修改')
  await act(async () =>
    Array.from(container.querySelectorAll<HTMLButtonElement>('aside button'))
      .find((b) => b.textContent?.includes('全部 Space'))!
      .click()
  )
  expect(container.textContent).toContain('非敏感请求头')
  expect(container.querySelector('[role=alert]')?.textContent).toContain('pnpm run setup')
  expect(container.querySelector('[role=alert]')?.textContent).toContain('egoh doctor')
  const reconnect = Array.from(container.querySelectorAll<HTMLButtonElement>('main button')).find((b) =>
    b.textContent?.includes('重新连接')
  )!
  await act(async () => reconnect.click())
  expect(sendMessage).toHaveBeenLastCalledWith({ type: 'RECONNECT_BRIDGE' })
})

it('offers recent window aliases, non-sensitive value datalists, and 1-click current-host narrowing in Popup', async () => {
  const { PopupApp } = await import('../src/ui/popup/PopupApp')
  const snap = {
    currentWindowId: 5,
    windowTerm: 'Space' as const,
    recentWindowNames: ['资金联调', '回归对照'],
    headerValueHistory: {
      'x-tt-env': ['ppe_fund_a', 'ppe_fund_b'],
      authorization: ['Bearer SHOULD_NOT_SHOW'],
    },
    presets: [],
    agentPolicy: { enabled: false, allowedHeaders: ['x-tt-env'], allowedWindowIds: [] },
    bridgeStatus: { connected: false, failed: false },
    auditLog: [],
    syncError: null,
    lastUndoByWindow: {},
    spaces: [
      {
        windowId: 5,
        name: 'Space 5',
        tabCount: 1,
        activeTabId: 1,
        activeTabOrigin: 'https://finance.example.test',
        tabs: [
          {
            id: 1,
            windowId: 5,
            title: 'Finance',
            url: 'https://finance.example.test/',
            origin: 'https://finance.example.test',
            active: true,
          },
        ],
        agentAllowed: false,
        binding: {
          windowId: 5,
          alias: '',
          presetId: null,
          shortName: 'CUST',
          color: '#345bd2',
          paused: false,
          headers: [
            { id: 'h1', enabled: true, name: 'x-tt-env', value: 'ppe_fund_a', operation: 'set' as const },
            { id: 'h2', enabled: false, name: 'Authorization', value: 'Bearer xyz', operation: 'set' as const },
          ],
          filter: { mode: 'all' as const, domains: [] },
          revision: 1,
          updatedAt: 1,
          updatedBy: 'user' as const,
        },
      },
    ],
  }
  const sendMessage = vi.fn(async (msg: { type: string }) => ({
    ok: true,
    data: msg.type === 'UPDATE_BINDING' ? { snapshot: snap } : snap,
  }))
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, onMessage: { addListener: vi.fn(), removeListener: vi.fn() } },
    tabs: { query: async () => [{ id: 1, windowId: 5 }] },
  })
  await act(async () => root.render(createElement(PopupApp)))

  // Non-sensitive header value has datalist suggestions; sensitive header does NOT
  const valInputs = container.querySelectorAll<HTMLInputElement>('input[placeholder="Value"]')
  expect(valInputs[0].getAttribute('list')).toBe('ego-val-h1')
  expect(valInputs[1].getAttribute('list')).toBeNull()
  expect(container.querySelector('#ego-val-h1')?.innerHTML).toContain('ppe_fund_b')
  expect(container.innerHTML).not.toContain('SHOULD_NOT_SHOW')

  // 1-click narrow to current host
  const narrowBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    b.textContent?.includes('仅限 finance.example.test')
  )!
  expect(narrowBtn).toBeTruthy()
  await act(async () => narrowBtn.click())
  expect(sendMessage).toHaveBeenLastCalledWith({
    type: 'UPDATE_BINDING',
    windowId: 5,
    patch: { filter: { mode: 'domains', domains: ['finance.example.test'] } },
  })

  // Recent window alias chips appear on rename click and save immediately
  const renameBtn = container.querySelector<HTMLButtonElement>('button[aria-label="重命名窗口"]')!
  await act(async () => renameBtn.click())
  const chip = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => b.textContent === '资金联调'
  )!
  expect(chip).toBeTruthy()
  await act(async () => chip.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })))
  expect(sendMessage).toHaveBeenLastCalledWith({ type: 'RENAME_SPACE', windowId: 5, name: '资金联调' })
})

it('deletes a group inline from the Popup dropdown and suggests reusing an identical group when saving', async () => {
  const { PopupApp } = await import('../src/ui/popup/PopupApp')
  const existingGroup = {
    id: 'g_n2',
    name: 'N2 画布',
    shortName: 'N2',
    color: '#0284c7',
    headers: [
      { id: 'gh1', enabled: true, name: 'x-use-ppe', value: '1', operation: 'set' as const },
      { id: 'gh2', enabled: true, name: 'x-tt-env', value: 'ppe_canvas', operation: 'set' as const },
    ],
    filter: { mode: 'all' as const, domains: [] },
    updatedAt: 100,
  }
  const snap = {
    currentWindowId: 5,
    windowTerm: 'Space' as const,
    presets: [existingGroup],
    agentPolicy: { blockedWindowIds: [], allowedDomains: [] },
    bridgeStatus: { connected: true, failed: false },
    auditLog: [],
    syncError: null,
    lastUndoByWindow: {},
    spaces: [
      {
        windowId: 5,
        name: 'Space 5',
        tabCount: 1,
        activeTabId: 1,
        activeTabOrigin: 'https://a.test',
        tabs: [],
        agentAllowed: true,
        binding: {
          windowId: 5,
          alias: '',
          presetId: null,
          shortName: 'CUST',
          color: '#345bd2',
          paused: false,
          headers: [
            { id: 'h1', enabled: true, name: 'X-TT-Env', value: 'ppe_canvas', operation: 'set' as const },
            { id: 'h2', enabled: true, name: 'x-use-ppe', value: '1', operation: 'set' as const },
          ],
          filter: { mode: 'all' as const, domains: [] },
          revision: 1,
          updatedAt: 1,
          updatedBy: 'user' as const,
        },
      },
    ],
  }
  const sendMessage = vi.fn(async (msg: { type: string }) => ({
    ok: true,
    data: msg.type === 'UPDATE_BINDING' ? { snapshot: snap } : snap,
  }))
  vi.stubGlobal('chrome', {
    runtime: { sendMessage, onMessage: { addListener: vi.fn(), removeListener: vi.fn() } },
    tabs: { query: async () => [{ id: 1, windowId: 5 }] },
  })
  await act(async () => root.render(createElement(PopupApp)))

  // 1. SavePresetForm detects identical group and lets user click 直接复用
  const saveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    b.textContent?.includes('保存为组')
  )!
  await act(async () => saveBtn.click())
  expect(container.textContent).toContain('已有相同配置的组「N2 画布」')
  const reuseBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
    b.textContent?.includes('直接复用')
  )!
  await act(async () => reuseBtn.click())
  expect(sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'UPDATE_BINDING',
      windowId: 5,
      patch: expect.objectContaining({ presetId: 'g_n2' }),
    })
  )

  // 2. GroupPicker dropdown inline 2-click delete sends DELETE_PRESET
  const picker = container.querySelector<HTMLButtonElement>('button[aria-label="切换 Header 组"]')!
  await act(async () => picker.click())
  const delIcon = document.body.querySelector<HTMLButtonElement>('button[aria-label="删除组 N2 画布"]')!
  expect(delIcon).toBeTruthy()
  await act(async () => delIcon.click())
  const confirmDel = document.body.querySelector<HTMLButtonElement>('button[aria-label="确认删除 N2 画布"]')!
  expect(confirmDel).toBeTruthy()
  await act(async () => confirmDel.click())
  expect(sendMessage).toHaveBeenLastCalledWith({ type: 'DELETE_PRESET', presetId: 'g_n2' })
})
