import { useCallback, useEffect, useState } from 'react'
import type { ExtensionSnapshot, RuntimeRequest } from '../../shared/types'

export async function sendRuntimeMessage<T = unknown>(msg: RuntimeRequest): Promise<T> {
  const res = (await chrome.runtime.sendMessage(msg)) as
    | { ok: true; data: T }
    | { ok: false; error: string }
    | undefined
  if (!res) throw new Error('扩展后台未响应')
  if (!res.ok) throw new Error(res.error || '操作失败')
  return res.data
}

export function useEgoHeader(options?: { windowId?: number; tabId?: number }) {
  const [snapshot, setSnapshot] = useState<ExtensionSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const data = await sendRuntimeMessage<ExtensionSnapshot>({
        type: 'GET_SNAPSHOT',
        windowId: options?.windowId,
        tabId: options?.tabId,
      })
      setSnapshot(data)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [options?.windowId, options?.tabId])

  useEffect(() => {
    void refresh()
    const onMessage = (message: unknown) => {
      if (message && typeof message === 'object' && (message as { type?: string }).type === 'EGOHEADER_STATE_UPDATED') {
        void refresh()
      }
    }
    chrome.runtime.onMessage.addListener(onMessage)
    return () => chrome.runtime.onMessage.removeListener(onMessage)
  }, [refresh])

  return { snapshot, setSnapshot, loading, error, refresh }
}
