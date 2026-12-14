import { Dropdown } from './Dropdown'
import {
  ArrowLeftRight,
  Check,
  Copy,
  Eye,
  EyeOff,
  Globe,
  Monitor,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { maskValue, tryDecodeJwt, tryFormatJson } from '../../shared/storage-utils'
import type {
  CookieItem,
  SiteDataSnapshot,
  SiteDiffResult,
  SiteTarget,
  SpaceSummary,
  StorageEntry,
  WindowTerm,
} from '../../shared/types'
import { sendRuntimeMessage } from '../hooks/useEgoHeader'
import { spaceLabel } from '../../shared/groups'
import { ToastBanner } from './Primitives'

type StoreTab = 'cookies' | 'local' | 'session'
type ValueView = 'raw' | 'json' | 'jwt'

export function SiteDataPanel({
  space,
  allSpaces,
  initialTabId,
  compact = false,
  term = 'Space',
}: {
  space: SpaceSummary | null
  allSpaces: SpaceSummary[]
  initialTabId: number | null
  compact?: boolean
  term?: WindowTerm
}) {
  const [picked, setPicked] = useState<{ windowId: number; tabId: number } | null>(null)
  const [storeTab, setStoreTab] = useState<StoreTab>('cookies')
  if (!space) return null
  const tabs = space.tabs.filter((t) => t.origin)
  const preferred = picked?.windowId === space.windowId ? picked.tabId : initialTabId
  const tab = tabs.find((t) => t.id === preferred) ?? tabs.find((t) => t.active) ?? tabs[0]
  if (!tab) return <div className="p-3 text-caption text-slate-500">{`当前 ${term} 没有可读取的 HTTP(S) 页面`}</div>
  return (
    <TabData
      key={`${space.windowId}:${tab.id}:${tab.url}`}
      windowId={space.windowId}
      selectedTabId={tab.id}
      setSelectedTabId={(tabId) => setPicked({ windowId: space.windowId, tabId })}
      httpTabsInSpace={tabs}
      allSpaces={allSpaces}
      compact={compact}
      term={term}
      storeTab={storeTab}
      setStoreTab={setStoreTab}
    />
  )
}

function TabData({
  windowId,
  selectedTabId,
  setSelectedTabId,
  httpTabsInSpace,
  allSpaces,
  compact,
  term,
  storeTab,
  setStoreTab,
}: {
  windowId: number
  selectedTabId: number
  setSelectedTabId: (id: number) => void
  httpTabsInSpace: SpaceSummary['tabs']
  allSpaces: SpaceSummary[]
  compact: boolean
  term: WindowTerm
  storeTab: StoreTab
  setStoreTab: (tab: StoreTab) => void
}) {
  const [sessionCookieOnly, setSessionCookieOnly] = useState(false)
  const [search, setSearch] = useState('')
  const [data, setData] = useState<SiteDataSnapshot | null>(null)
  const [loading, setLoading] = useState(false)
  const [toast, setToast] = useState<{ msg: string; tone: 'info' | 'error' | 'warn' } | null>(null)

  // Selected item state for detail inspector
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [revealed, setRevealed] = useState<Record<string, boolean>>({})
  const [valueView, setValueView] = useState<ValueView>('raw')
  const [editValue, setEditValue] = useState('')
  const [copiedId, setCopiedId] = useState<string | null>(null)

  // New entry inline form
  const [creating, setCreating] = useState(false)
  const [newKey, setNewKey] = useState('')
  const [newVal, setNewVal] = useState('')

  // Diff modal state
  const [showDiff, setShowDiff] = useState(false)
  const [diffTargetTabId, setDiffTargetTabId] = useState<number | null>(null)
  const [diffResult, setDiffResult] = useState<SiteDiffResult | null>(null)

  const target: SiteTarget | null =
    data &&
    data.windowId === windowId &&
    data.tabId === selectedTabId &&
    data.origin &&
    data.storeId &&
    data.documentId &&
    !loading
      ? {
          windowId,
          tabId: selectedTabId,
          url: data.url,
          origin: data.origin,
          storeId: data.storeId,
          documentId: data.documentId,
        }
      : null

  const loadData = useCallback(async () => {
    setData(null)
    setRevealed({})
    setSelectedKey(null)
    setDiffResult(null)
    setCreating(false)
    setNewKey('')
    setNewVal('')
    setLoading(true)
    try {
      const snap = await sendRuntimeMessage<SiteDataSnapshot>({
        type: 'GET_SITE_DATA',
        windowId,
        tabId: selectedTabId,
      })
      setData(snap)
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : '读取站点数据失败', tone: 'error' })
    } finally {
      setLoading(false)
    }
  }, [selectedTabId, windowId])

  useEffect(() => {
    void loadData()
  }, [loadData])

  const filteredCookies = useMemo(() => {
    const list = data?.cookies || []
    return list.filter((c) => {
      if (sessionCookieOnly && !c.session) return false
      if (
        search &&
        !c.name.toLowerCase().includes(search.toLowerCase()) &&
        !c.domain.toLowerCase().includes(search.toLowerCase())
      ) {
        return false
      }
      return true
    })
  }, [data?.cookies, sessionCookieOnly, search])

  const filteredStorage = useMemo(() => {
    const list = storeTab === 'local' ? data?.localStorage || [] : data?.sessionStorage || []
    if (!search) return list
    const q = search.toLowerCase()
    return list.filter((e) => e.key.toLowerCase().includes(q))
  }, [data?.localStorage, data?.sessionStorage, storeTab, search])

  const selectedCookie: CookieItem | null =
    storeTab === 'cookies' ? filteredCookies.find((c) => c.key === selectedKey) || null : null
  const selectedStorage: StorageEntry | null =
    storeTab !== 'cookies' ? filteredStorage.find((e) => e.key === selectedKey) || null : null

  useEffect(() => {
    if (selectedCookie) {
      setEditValue(selectedCookie.value)
      setValueView('raw')
    } else if (selectedStorage) {
      setEditValue(selectedStorage.value)
      setValueView('raw')
    }
  }, [selectedCookie?.key, selectedStorage?.key])

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      setTimeout(() => setCopiedId(null), 1400)
    } catch {
      setToast({ msg: '复制失败', tone: 'error' })
    }
  }

  const handleSaveSelected = async () => {
    if (!target) return
    try {
      if (selectedCookie) {
        const snap = await sendRuntimeMessage<SiteDataSnapshot>({
          type: 'SET_COOKIE',
          target,
          cookieKey: selectedCookie.key,
          cookie: { name: selectedCookie.name, value: editValue },
        })
        setData(snap)
        setToast({ msg: `已更新 Cookie: ${selectedCookie.name}`, tone: 'info' })
      } else if (selectedStorage) {
        const snap = await sendRuntimeMessage<SiteDataSnapshot>({
          type: 'SET_WEB_STORAGE',
          target,
          area: storeTab === 'local' ? 'local' : 'session',
          key: selectedStorage.key,
          value: editValue,
        })
        setData(snap)
        setToast({ msg: `已更新 ${selectedStorage.key}`, tone: 'info' })
      }
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : '保存失败', tone: 'error' })
    }
  }

  const handleDeleteCookie = async (c: CookieItem) => {
    if (!target) return
    try {
      const snap = await sendRuntimeMessage<SiteDataSnapshot>({
        type: 'DELETE_COOKIE',
        target,
        cookieKey: c.key,
      })
      setData(snap)
      if (selectedKey === c.key) setSelectedKey(null)
      setToast({ msg: `已删除 Cookie: ${c.name}`, tone: 'info' })
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : '删除失败', tone: 'error' })
    }
  }

  const handleDeleteStorage = async (entry: StorageEntry) => {
    if (!target) return
    try {
      const snap = await sendRuntimeMessage<SiteDataSnapshot>({
        type: 'DELETE_WEB_STORAGE',
        target,
        area: storeTab === 'local' ? 'local' : 'session',
        key: entry.key,
      })
      setData(snap)
      if (selectedKey === entry.key) setSelectedKey(null)
      setToast({ msg: `已删除 ${entry.key}`, tone: 'info' })
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : '删除失败', tone: 'error' })
    }
  }

  const handleCreate = async () => {
    if (!target || !newKey.trim()) return
    try {
      if (storeTab === 'cookies') {
        const snap = await sendRuntimeMessage<SiteDataSnapshot>({
          type: 'SET_COOKIE',
          target,
          cookie: { name: newKey.trim(), value: newVal },
        })
        setData(snap)
      } else {
        const snap = await sendRuntimeMessage<SiteDataSnapshot>({
          type: 'SET_WEB_STORAGE',
          target,
          area: storeTab,
          key: newKey.trim(),
          value: newVal,
        })
        setData(snap)
      }
      setCreating(false)
      setNewKey('')
      setNewVal('')
      setToast({ msg: '新增成功', tone: 'info' })
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : '新增失败', tone: 'error' })
    }
  }

  const comparableTabs = useMemo(() => {
    return allSpaces.flatMap((s) =>
      s.tabs
        .filter((t) => Boolean(t.origin) && t.id !== selectedTabId)
        .map((t) => ({
          id: t.id,
          label: `[${spaceLabel(s)}] ${t.title.slice(0, 26)} (${t.origin})`,
        }))
    )
  }, [allSpaces, selectedTabId])

  const runDiff = async (otherId: number) => {
    if (!selectedTabId) return
    setDiffTargetTabId(otherId)
    try {
      const res = await sendRuntimeMessage<SiteDiffResult>({
        type: 'DIFF_SITE_DATA',
        leftTabId: selectedTabId,
        rightTabId: otherId,
        kind: storeTab,
      })
      setDiffResult(res)
    } catch (err) {
      setToast({ msg: err instanceof Error ? err.message : '对比失败', tone: 'error' })
    }
  }

  const activeDetailValue = selectedCookie ? selectedCookie.value : selectedStorage ? selectedStorage.value : ''
  const activeDetailSensitive = selectedCookie
    ? selectedCookie.sensitive
    : selectedStorage
      ? selectedStorage.sensitive
      : false
  const activeDetailId = selectedCookie ? selectedCookie.key : selectedStorage ? selectedStorage.key : ''
  const isDetailRevealed = !activeDetailSensitive || Boolean(revealed[activeDetailId])
  const jsonInfo = useMemo(() => tryFormatJson(editValue), [editValue])
  const jwtInfo = useMemo(() => tryDecodeJwt(editValue), [editValue])

  return (
    <div className="flex flex-col gap-2.5">
      <ToastBanner message={toast?.msg ?? null} tone={toast?.tone} onClose={() => setToast(null)} />

      {/* Scope bar: Origin / Tab picker + Storage Scope Banner */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {!compact && httpTabsInSpace.length > 0 && (
            <Dropdown
              label="选择标签页"
              className="max-w-[340px]"
              value={String(selectedTabId)}
              options={httpTabsInSpace.map((t) => ({
                value: String(t.id),
                label: (t.active ? '● ' : '') + t.origin + ' — ' + t.title.slice(0, 28),
              }))}
              onChange={(id) => {
                setSelectedTabId(Number(id))
                setSelectedKey(null)
              }}
            />
          )}
          {compact && data?.origin && <span className="truncate text-caption text-slate-600">{data.origin}</span>}
        </div>

        <div className="flex items-center gap-1.5">
          <button type="button" className="ego-btn !px-2 !py-1" onClick={() => void loadData()} title="重新读取">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            className="ego-btn !px-2 !py-1"
            disabled={!target}
            onClick={() => setCreating((v) => !v)}
          >
            <Plus className="h-3.5 w-3.5" /> 新建
          </button>
          {!compact && comparableTabs.length > 0 && (
            <button type="button" className="ego-btn !px-2 !py-1" onClick={() => setShowDiff((v) => !v)}>
              <ArrowLeftRight className="h-3.5 w-3.5" /> 对比其他 {term} / 标签
            </button>
          )}
        </div>
      </div>

      {/* Underline sub-tabs (distinct visual hierarchy from top pill tabs) */}
      <div className="flex items-center justify-between border-b border-slate-200/80">
        <div className="flex items-center gap-4">
          {(
            [
              [
                'cookies',
                `Cookies (${sessionCookieOnly || search ? filteredCookies.length + '/' : ''}${data?.cookies.length ?? 0})`,
              ],
              ['local', `Local (${data?.localStorage.length ?? 0})`],
              ['session', `Session (${data?.sessionStorage.length ?? 0})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setRevealed({})
                setCreating(false)
                setNewKey('')
                setNewVal('')
                setStoreTab(id)
                setSelectedKey(null)
                setDiffResult(null)
              }}
              className={`cursor-pointer border-0 border-b-2 bg-transparent pb-1.5 text-label transition-colors ${
                storeTab === id
                  ? 'border-sky-600 font-semibold text-sky-900'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Explicit storage isolation scope banner */}
      <div
        className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-caption ${
          storeTab === 'session'
            ? 'border-emerald-200/80 bg-emerald-50/75 text-emerald-900'
            : 'border-sky-200 bg-sky-50 text-sky-900'
        }`}
      >
        {storeTab === 'session' ? (
          <>
            <Monitor className="h-3.5 w-3.5 shrink-0" />
            <span>只影响这个标签页，其他标签页不受影响。</span>
          </>
        ) : (
          <>
            <Globe className="h-3.5 w-3.5 shrink-0" />
            <span>
              {storeTab === 'cookies'
                ? `改动或删除 Cookie 后，其他 ${term} 里的同一网站也可能需要重新登录。`
                : `修改这里的数据，其他 ${term} 中的同一网站也可能受影响。`}
            </span>
          </>
        )}
      </div>

      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`筛选 ${storeTab === 'cookies' ? 'Cookie 名称或域名' : 'Key 名称'}...`}
            className="ego-input w-full !pl-8"
          />
        </div>
        {storeTab === 'cookies' && (
          <label
            className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 text-label text-slate-700"
            title="临时 Cookie 没有固定过期时间，通常在退出浏览器后清除"
          >
            <input
              type="checkbox"
              className="ego-checkbox !h-3.5 !w-3.5"
              checked={sessionCookieOnly}
              onChange={(e) => setSessionCookieOnly(e.target.checked)}
            />
            只看临时 Cookie
          </label>
        )}
      </div>
      {storeTab === 'cookies' && sessionCookieOnly && (
        <p className="text-caption text-slate-600">临时 Cookie 没有固定过期时间，通常在退出浏览器后清除。</p>
      )}

      {creating && (
        <div className="glass-card flex flex-wrap items-center gap-1.5 p-2">
          <input
            type="text"
            value={newKey}
            onChange={(e) => setNewKey(e.target.value)}
            placeholder="Name / Key"
            className="ego-input w-[36%]"
          />
          <input
            type="text"
            value={newVal}
            onChange={(e) => setNewVal(e.target.value)}
            placeholder="Value"
            className="ego-input min-w-0 flex-1"
          />
          <button type="button" className="ego-btn ego-btn-primary" onClick={handleCreate}>
            保存
          </button>
          <button type="button" className="ego-btn" onClick={() => setCreating(false)}>
            取消
          </button>
        </div>
      )}

      {data?.error ? (
        <div className="rounded-xl border border-slate-200 bg-white/60 p-3 text-center text-label text-slate-500">
          {data.error}
        </div>
      ) : (
        <div className={compact ? 'flex flex-col gap-1.5' : 'grid grid-cols-[minmax(0,1fr)_minmax(280px,340px)] gap-3'}>
          {/* List */}
          <div className={`ego-scroll flex flex-col gap-1 ${compact ? 'max-h-[210px]' : 'max-h-[420px]'}`}>
            {storeTab === 'cookies' ? (
              filteredCookies.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300/70 py-6 text-center text-label text-slate-400">
                  暂无匹配的 Cookie
                </div>
              ) : (
                filteredCookies.map((c) => {
                  const isSel = selectedKey === c.key
                  const showVal = !c.sensitive || Boolean(revealed[c.key])
                  return (
                    <div
                      key={c.key}
                      onClick={() => setSelectedKey(c.key)}
                      className={`group flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 transition-colors ${
                        isSel
                          ? 'border-sky-400 bg-sky-50/90'
                          : 'border-slate-200/80 bg-white/80 hover:border-sky-200 hover:bg-white'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-label font-medium text-slate-900">{c.name}</span>
                          {c.session && (
                            <span
                              className="rounded bg-sky-100 px-1 text-micro text-sky-700"
                              title="未设置固定过期时间"
                            >
                              临时
                            </span>
                          )}
                          {c.httpOnly && (
                            <span className="rounded bg-slate-100 px-1 text-micro text-slate-600">HttpOnly</span>
                          )}
                        </div>
                        <div className="truncate text-caption text-slate-500">
                          {showVal ? c.value : maskValue(c.value)}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                        {c.sensitive && (
                          <button
                            type="button"
                            className="cursor-pointer border-0 bg-transparent p-1 text-slate-400 hover:text-slate-700"
                            onClick={() => setRevealed((r) => ({ ...r, [c.key]: !r[c.key] }))}
                            title={showVal ? '遮盖' : '显示值'}
                          >
                            {showVal ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                          </button>
                        )}
                        <button
                          type="button"
                          className="cursor-pointer border-0 bg-transparent p-1 text-slate-400 hover:text-sky-700"
                          onClick={() => void handleCopy(c.key, c.value)}
                          title="复制值"
                        >
                          {copiedId === c.key ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          className="cursor-pointer border-0 bg-transparent p-1 text-slate-400 hover:text-rose-600"
                          onClick={() => void handleDeleteCookie(c)}
                          title="删除此 Cookie"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )
                })
              )
            ) : filteredStorage.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300/70 py-6 text-center text-label text-slate-400">
                暂无匹配的 {storeTab === 'local' ? 'localStorage' : 'sessionStorage'} 项
              </div>
            ) : (
              filteredStorage.map((entry) => {
                const isSel = selectedKey === entry.key
                const showVal = !entry.sensitive || Boolean(revealed[entry.key])
                return (
                  <div
                    key={entry.key}
                    onClick={() => setSelectedKey(entry.key)}
                    className={`group flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 transition-colors ${
                      isSel
                        ? 'border-sky-400 bg-sky-50/90'
                        : 'border-slate-200/80 bg-white/80 hover:border-sky-200 hover:bg-white'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-label font-medium text-slate-900">{entry.key}</div>
                      <div className="truncate text-caption text-slate-500">
                        {showVal ? entry.value : maskValue(entry.value)}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                      {entry.sensitive && (
                        <button
                          type="button"
                          className="cursor-pointer border-0 bg-transparent p-1 text-slate-400 hover:text-slate-700"
                          onClick={() => setRevealed((r) => ({ ...r, [entry.key]: !r[entry.key] }))}
                          title={showVal ? '遮盖' : '显示值'}
                        >
                          {showVal ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </button>
                      )}
                      <button
                        type="button"
                        className="cursor-pointer border-0 bg-transparent p-1 text-slate-400 hover:text-sky-700"
                        onClick={() => void handleCopy(entry.key, entry.value)}
                        title="复制值"
                      >
                        {copiedId === entry.key ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        className="cursor-pointer border-0 bg-transparent p-1 text-slate-400 hover:text-rose-600"
                        onClick={() => void handleDeleteStorage(entry)}
                        title="删除此项"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )
              })
            )}
          </div>

          {/* Right Detail Inspector (Dashboard full mode) */}
          {!compact && (
            <div className="glass-card flex flex-col gap-2.5 p-3">
              {selectedCookie || selectedStorage ? (
                <>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-body font-semibold text-slate-900">
                        {selectedCookie ? selectedCookie.name : selectedStorage?.key}
                      </div>
                      {selectedCookie && (
                        <div className="mt-0.5 text-caption text-slate-500">
                          {selectedCookie.domain}
                          {selectedCookie.path} ·{' '}
                          {selectedCookie.session
                            ? '临时，未设置固定过期时间'
                            : new Date((selectedCookie.expirationDate || 0) * 1000).toLocaleString()}
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {activeDetailSensitive && (
                        <button
                          type="button"
                          className="ego-btn !px-2 !py-1"
                          onClick={() => setRevealed((r) => ({ ...r, [activeDetailId]: !r[activeDetailId] }))}
                        >
                          {isDetailRevealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </button>
                      )}
                      <button
                        type="button"
                        className="ego-btn !px-2 !py-1"
                        onClick={() => void handleCopy('detail', activeDetailValue)}
                      >
                        {copiedId === 'detail' ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  {selectedCookie && (
                    <div className="flex flex-wrap gap-1 text-micro">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">
                        SameSite: {selectedCookie.sameSite}
                      </span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">
                        {selectedCookie.hostOnly ? 'HostOnly' : 'Subdomains'}
                      </span>
                      {selectedCookie.secure && (
                        <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700">Secure</span>
                      )}
                      {selectedCookie.httpOnly && (
                        <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800">HttpOnly</span>
                      )}
                      {selectedCookie.partitionTopLevelSite && (
                        <span className="rounded bg-violet-50 px-1.5 py-0.5 text-violet-700">
                          分区: {selectedCookie.partitionTopLevelSite}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Value format switcher: Raw / JSON / JWT */}
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setValueView('raw')}
                        className={`cursor-pointer rounded-md border px-2 py-0.5 text-caption ${
                          valueView === 'raw'
                            ? 'border-sky-400 bg-sky-50 text-sky-900'
                            : 'border-slate-200 bg-white text-slate-600'
                        }`}
                      >
                        编辑原文
                      </button>
                      {jsonInfo.isJson && (
                        <button
                          type="button"
                          onClick={() => setValueView('json')}
                          className={`cursor-pointer rounded-md border px-2 py-0.5 text-caption ${
                            valueView === 'json'
                              ? 'border-sky-400 bg-sky-50 text-sky-900'
                              : 'border-slate-200 bg-white text-slate-600'
                          }`}
                        >
                          JSON 格式化
                        </button>
                      )}
                      {jwtInfo && (
                        <button
                          type="button"
                          onClick={() => setValueView('jwt')}
                          className={`cursor-pointer rounded-md border px-2 py-0.5 text-caption ${
                            valueView === 'jwt'
                              ? 'border-sky-400 bg-sky-50 text-sky-900'
                              : 'border-slate-200 bg-white text-slate-600'
                          }`}
                        >
                          JWT 解码
                        </button>
                      )}
                    </div>
                  </div>

                  {!isDetailRevealed ? (
                    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 py-8 text-label text-slate-500">
                      <span>敏感凭据已遮盖</span>
                      <button
                        type="button"
                        className="ego-btn"
                        onClick={() => setRevealed((r) => ({ ...r, [activeDetailId]: true }))}
                      >
                        <Eye className="h-3.5 w-3.5" /> 点击查看并编辑
                      </button>
                    </div>
                  ) : valueView === 'raw' ? (
                    <textarea
                      rows={8}
                      value={editValue}
                      onChange={(e) => setEditValue(e.target.value)}
                      className="ego-input w-full resize-y text-label"
                    />
                  ) : valueView === 'json' ? (
                    <pre className="ego-scroll max-h-[210px] rounded-xl border border-slate-200 bg-slate-50 p-2 text-caption whitespace-pre-wrap break-all">
                      {jsonInfo.formatted}
                    </pre>
                  ) : (
                    <pre className="ego-scroll max-h-[210px] rounded-xl border border-slate-200 bg-slate-50 p-2 text-caption whitespace-pre-wrap break-all">
                      {JSON.stringify(jwtInfo, null, 2)}
                    </pre>
                  )}

                  <div className="flex items-center justify-between pt-1">
                    <button
                      type="button"
                      className="ego-btn ego-btn-danger"
                      onClick={() =>
                        selectedCookie
                          ? void handleDeleteCookie(selectedCookie)
                          : selectedStorage && void handleDeleteStorage(selectedStorage)
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" /> 删除
                    </button>
                    <button
                      type="button"
                      className="ego-btn ego-btn-primary"
                      disabled={!isDetailRevealed || editValue === activeDetailValue}
                      onClick={() => void handleSaveSelected()}
                    >
                      <Save className="h-3.5 w-3.5" /> 保存修改
                    </button>
                  </div>
                </>
              ) : (
                <div className="flex h-full min-h-[220px] items-center justify-center text-center text-label text-slate-400">
                  在左侧点击任意一项
                  <br />
                  查看完整值（支持 JSON / JWT）与编辑
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Lightweight cross-Space / cross-Tab diff drawer */}
      {!compact && showDiff && (
        <div className="glass-card flex flex-col gap-2 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-label font-semibold">对比差异（{storeTab}）</span>
            <Dropdown
              label="对比标签页"
              className="max-w-[360px]"
              value={String(diffTargetTabId ?? '')}
              placeholder="选择要对比的另一标签页"
              options={comparableTabs.map((t) => ({ value: String(t.id), label: t.label }))}
              onChange={(id) => void runDiff(Number(id))}
            />
          </div>

          {diffResult && (
            <div className="flex flex-col gap-1.5">
              {diffResult.sharedStorageLikely && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-caption text-amber-800">
                  两个标签同源且共享浏览器 {diffResult.kind} 存储，正常情况下应完全一致。
                </div>
              )}
              {diffResult.items.length === 0 ? (
                <div className="text-label text-emerald-700">✓ 两者完全一致，无差异项。</div>
              ) : (
                <div className="ego-scroll max-h-[180px] flex flex-col gap-1">
                  {diffResult.items.map((item) => (
                    <div
                      key={item.key}
                      className="rounded-lg border border-slate-200 bg-white/80 px-2 py-1 text-caption"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-900">{item.key}</span>
                        <span className="rounded bg-slate-100 px-1.5 text-micro text-slate-600">
                          {item.status === 'only_left'
                            ? '仅左侧有'
                            : item.status === 'only_right'
                              ? '仅右侧有'
                              : '值不同'}
                        </span>
                      </div>
                      <div className="mt-0.5 text-slate-600">
                        左：
                        {item.leftValue === undefined
                          ? '—'
                          : item.sensitive
                            ? maskValue(item.leftValue)
                            : item.leftValue.slice(0, 80)}
                        <br />
                        右：
                        {item.rightValue === undefined
                          ? '—'
                          : item.sensitive
                            ? maskValue(item.rightValue)
                            : item.rightValue.slice(0, 80)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
