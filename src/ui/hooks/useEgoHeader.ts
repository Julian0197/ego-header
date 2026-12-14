import { useEffect, useState } from 'react'
import type { ExtensionSnapshot, RuntimeRequest } from '../../shared/types'

export async function sendRuntimeMessage<T = unknown>(msg: RuntimeRequest): Promise<T> {
  const res = (await chrome.runtime.sendMessage(msg)) as
    { ok: true; data: T } | { ok: false; error: string } | undefined
  if (!res) throw new Error('扩展后台未响应')
  if (!res.ok) throw new Error(res.error || '操作失败')
  return res.data
}

export function useEgoHeader(options: { windowId?: number; tabId?: number } | null) {
  const [snapshot, setSnapshot] = useState<ExtensionSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const ready = options !== null
  const { windowId, tabId } = options ?? {}
  useEffect(() => {
    if (!ready) return
    let disposed = false
    let reading = false
    let pending = false
    async function refresh() {
      if (reading) {
        pending = true
        return
      }
      reading = true
      do {
        pending = false
        try {
          const data = await sendRuntimeMessage<ExtensionSnapshot>({ type: 'GET_SNAPSHOT', windowId, tabId })
          if (disposed) return
          setSnapshot(data)
          setError(null)
        } catch (err) {
          if (disposed) return
          setError(err instanceof Error ? err.message : String(err))
        }
        setLoading(false)
      } while (pending)
      reading = false
    }
    void refresh()
    const onMessage = (message: { type?: string } | null) => {
      if (message?.type === 'EGOHEADER_STATE_UPDATED') void refresh()
    }
    chrome.runtime.onMessage.addListener(onMessage)
    return () => {
      disposed = true
      chrome.runtime.onMessage.removeListener(onMessage)
    }
  }, [ready, windowId, tabId])

  return { snapshot, setSnapshot, loading, error }
}
