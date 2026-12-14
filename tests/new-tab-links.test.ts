import { afterEach, expect, it, vi } from 'vitest'
import { setNewTabLinks } from '../src/background/new-tab-links'

afterEach(() => {
  setNewTabLinks(false)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function fixture() {
  const send = vi.fn(async () => ({ ok: true }))
  vi.stubGlobal('chrome', { runtime: { id: 'test', sendMessage: send } })
  const listen = vi.spyOn(window, 'addEventListener')
  setNewTabLinks(true)
  const a = document.createElement('a')
  a.href = 'https://example.test/page'
  a.target = '_blank'
  const click = (options: Partial<MouseEvent> = {}) => {
    const type = options.type ?? 'click'
    const listener = listen.mock.calls.find(([event]) => event === type)![1] as EventListener
    const prevent = vi.fn()
    listener({
      type,
      button: 0,
      shiftKey: false,
      metaKey: false,
      ctrlKey: false,
      cancelable: true,
      isTrusted: true,
      composedPath: () => [a],
      preventDefault: prevent,
      ...options,
    } as unknown as MouseEvent)
    return prevent
  }
  return { a, send, click, listen }
}

it('sends only the link and focus preference and removes listeners when paused', () => {
  const { a, send, click, listen } = fixture()
  setNewTabLinks(true)
  expect(listen.mock.calls.map(([e]) => e)).toEqual(['click', 'auxclick'])
  expect(click()).toHaveBeenCalledOnce()
  a.target = '_self'
  click({ metaKey: true })
  click({ ctrlKey: true })
  click({ type: 'auxclick', button: 1 })
  click({ metaKey: true, shiftKey: true })
  expect(send.mock.calls).toEqual(
    [true, false, false, false, true].map((active) => [{ type: 'OPEN_SPACE_LINK', url: a.href, active }])
  )
  const options = listen.mock.calls[0][2] as AddEventListenerOptions
  setNewTabLinks(false)
  expect(options.signal?.aborted).toBe(true)
})

it('leaves page-handled, synthetic, named, download and non-web links alone', () => {
  const { a, send, click } = fixture()
  for (const opts of [
    { isTrusted: false },
    { defaultPrevented: true },
    { altKey: true },
    { shiftKey: true },
    { button: 2 },
  ]) {
    expect(click(opts)).not.toHaveBeenCalled()
  }
  a.target = 'reports'
  click()
  a.target = '_blank'
  a.download = 'report'
  click()
  a.removeAttribute('download')
  a.rel = 'opener'
  click()
  a.rel = ''
  a.href = 'mailto:test@example.test'
  click()
  expect(send).not.toHaveBeenCalled()
})
