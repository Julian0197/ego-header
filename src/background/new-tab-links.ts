// Chrome serializes this function into the isolated world. Never pass headers or rules to a page.
export function setNewTabLinks(enabled: boolean) {
  const state = window as Window & { egoHeaderLinks?: AbortController }
  if (!enabled) {
    state.egoHeaderLinks?.abort()
    delete state.egoHeaderLinks
    return
  }
  if (state.egoHeaderLinks) return
  const controller = new AbortController()
  state.egoHeaderLinks = controller

  function openLink(event: MouseEvent) {
    if (!event.isTrusted || !event.cancelable || event.defaultPrevented || event.altKey || !chrome.runtime?.id) return
    const middle = event.type === 'auxclick' && event.button === 1
    if (!middle && (event.type !== 'click' || event.button !== 0)) return

    const anchor = event.composedPath().find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement)
    if (
      !anchor?.hasAttribute('href') ||
      anchor.hasAttribute('download') ||
      anchor.relList.contains('opener') ||
      anchor.hasAttribute('ping') ||
      anchor.hasAttribute('attributionsrc')
    )
      return
    const modified = middle || event.metaKey || event.ctrlKey
    const target = anchor.getAttribute('target') ?? document.querySelector<HTMLBaseElement>('base[target]')?.target
    if (!modified && (event.shiftKey || target?.toLowerCase() !== '_blank')) return
    if (!/^https?:$/i.test(anchor.protocol) || anchor.username || anchor.password) return

    // Run on window in the bubble phase so site routers can cancel their own links first.
    event.preventDefault()
    const failed = () => {
      const notice = document.createElement('div')
      notice.setAttribute('role', 'alert')
      notice.textContent = 'EgoHeader 未能准备好新标签页，请检查规则后重试。'
      notice.style.cssText =
        'position:fixed;top:12px;left:12px;z-index:2147483647;padding:10px;background:#fff;color:#18233c;border:1px solid #dce3ef;border-radius:8px'
      document.body?.append(notice)
      setTimeout(() => notice.remove(), 4500)
    }
    void chrome.runtime
      .sendMessage({
        type: 'OPEN_SPACE_LINK',
        url: anchor.href,
        active: !modified || event.shiftKey,
      })
      .then((result) => {
        if (!result?.ok) failed()
      }, failed)
  }

  window.addEventListener('click', openLink, { signal: controller.signal })
  window.addEventListener('auxclick', openLink, { signal: controller.signal })
}

// Only add listeners in Spaces with active rules. The browser drops them on navigation.
let enabledTabs = new Set<number>()

function refreshLinkHandler(tab: chrome.tabs.Tab) {
  if (tab.id == null || tab.discarded || !/^https?:\/\//i.test(tab.url ?? '')) return
  void chrome.scripting
    .executeScript({
      target: { tabId: tab.id },
      func: setNewTabLinks,
      args: [enabledTabs.has(tab.id)],
      injectImmediately: true,
    })
    .catch(() => {
      // Restricted pages and tabs closed during navigation retain native behavior.
    })
}

export function syncLinkHandlers(windows: chrome.windows.Window[], enabledWindows: ReadonlyMap<number, unknown>) {
  const previous = enabledTabs
  enabledTabs = new Set()
  for (const win of windows) {
    const enabled = win.id != null && enabledWindows.has(win.id)
    for (const tab of win.tabs ?? []) {
      if (tab.id == null) continue
      if (enabled) enabledTabs.add(tab.id)
      if (enabled !== previous.has(tab.id)) refreshLinkHandler(tab)
    }
  }
}

export function onTabLoad(tab: chrome.tabs.Tab) {
  if (tab.id != null && enabledTabs.has(tab.id)) refreshLinkHandler(tab)
}
