import { act, createElement, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SiteDataPanel } from '../src/ui/components/SiteDataPanel'
import { HeaderEditor, type HeaderEditorHandle } from '../src/ui/components/HeaderEditor'
import type { SpaceSummary } from '../src/shared/types'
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
      cookies: [{ key: 'id', name: 'tab-' + tabId, value: 'test', domain: 'a.test' }],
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
})

function editValue(value = 'draft') {
  const input = container.querySelectorAll<HTMLInputElement>('input[placeholder="Value"]')[1]
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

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
