import { ChevronRight, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { currentGroup, isUserGroup, spaceLabel } from '../../shared/groups'
import type { ExtensionSnapshot, HeaderRow, RuntimeRequest, SpaceSummary } from '../../shared/types'
import { GlassSwitch, StatusPill } from '../components/Primitives'
import { headerStatus } from '../headerGroups'
import { sendRuntimeMessage } from '../hooks/useEgoHeader'

export function HeaderNames({
  headers,
  responseHeaders = [],
}: {
  headers: HeaderRow[]
  responseHeaders?: HeaderRow[]
}) {
  const names = (rows: HeaderRow[], response: boolean) =>
    rows
      .filter((h) => h.name.trim())
      .map((row) => (
        <span
          key={row.id}
          className={`max-w-full break-all rounded-md px-1.5 py-0.5 text-label ${row.enabled ? 'bg-sky-50 text-sky-900' : 'bg-slate-100 text-slate-500 line-through'}`}
        >
          {response && '响应 · '}
          {row.operation === 'remove' && '移除 · '}
          {row.name}
        </span>
      ))
  const request = names(headers, false)
  const response = names(responseHeaders, true)
  if (!request.length && !response.length) return <span className="text-label text-slate-500">暂无 Header</span>
  return (
    <>
      {request}
      {response}
    </>
  )
}

function overviewStatus(space: SpaceSummary) {
  const b = space.binding
  if (b?.paused) return { tone: 'paused', text: '已暂停' } as const
  const rows = [...(b?.headers ?? []), ...(b?.responseHeaders ?? [])].filter((h) => h.name.trim())
  if (!rows.length && !b?.filter.rules?.length && b?.filter.mode !== 'domains')
    return { tone: 'idle', text: '未配置' } as const
  if (rows.length && !rows.some((h) => h.enabled)) return { tone: 'idle', text: '未勾选' } as const
  return headerStatus(space)
}

export function SpaceOverview({
  snapshot,
  onEdit,
  onSnapshot,
  onError,
}: {
  snapshot: ExtensionSnapshot
  onEdit: (windowId: number) => void
  onSnapshot: (snapshot: ExtensionSnapshot) => void
  onError: (message: string) => void
}) {
  const { spaces, bridgeStatus } = snapshot
  const term = snapshot.windowTerm ?? 'Space'
  const groups = snapshot.presets.filter(isUserGroup)
  const [pending, setPending] = useState(false)
  const history = snapshot.auditLog.filter((entry) => entry.actor !== 'user').slice(0, 20)
  const run = async (message: RuntimeRequest) => {
    setPending(true)
    try {
      onSnapshot(await sendRuntimeMessage<ExtensionSnapshot>(message))
      return true
    } catch (error) {
      onError(error instanceof Error ? error.message : '保存失败')
      return false
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="glass-card divide-y divide-slate-200">
        <div className="space-list-line text-caption text-slate-600">
          <span>{term} / 当前组</span>
          <span>Header</span>
          <span>状态</span>
          <span className="text-center">允许 Agent</span>
        </div>
        {spaces.map((space) => {
          const { windowId, binding } = space
          const group = currentGroup(binding, groups)
          const name = spaceLabel(space, false, term)
          return (
            <div className="space-list-line" key={windowId}>
              <button
                type="button"
                title={spaceLabel(space, true, term)}
                aria-label={'编辑 ' + spaceLabel(space, true, term)}
                onClick={() => onEdit(windowId)}
                className="group flex min-w-0 cursor-pointer items-center gap-2 text-left hover:text-sky-700"
              >
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ background: binding && !binding.paused ? binding.color : '#94a3b8' }}
                />
                <span className="min-w-0">
                  <span className="block truncate font-bold group-hover:underline">{name}</span>
                  <span className="block truncate text-caption text-slate-600">
                    {group?.name ?? '默认组'} · {space.tabCount} 个标签
                  </span>
                </span>
                <ChevronRight size={15} className="shrink-0 text-slate-500" />
              </button>
              <div className="space-names flex min-w-0 flex-wrap gap-1.5">
                <HeaderNames headers={binding?.headers ?? []} responseHeaders={binding?.responseHeaders} />
              </div>
              <div>
                <StatusPill {...overviewStatus(space)} />
              </div>
              <div className="space-grant flex items-center justify-center gap-2">
                <span className="text-caption text-slate-600">允许 Agent</span>
                <GlassSwitch
                  checked={space.agentAllowed}
                  label={'允许 Agent 操作 ' + spaceLabel(space, true, term)}
                  disabled={pending}
                  onChange={(allowed) => void run({ type: 'SET_SPACE_ACCESS', windowId, allowed })}
                />
              </div>
            </div>
          )
        })}
        {!spaces.length && <div className="p-4 text-slate-500">暂无打开的 {term}</div>}
      </div>
      <div className="flex flex-wrap items-center gap-2 px-1 text-caption text-slate-600">
        <span>
          点 {term} 名称编辑，划线表示未勾选。默认允许 Agent 读写所有未锁定 {term} 的非敏感请求头（Cookie / Token 等敏感头自动保护），可按需关闭开关锁定单个 {term}。
        </span>
      </div>
      {!bridgeStatus.connected && bridgeStatus.failed && (
        <div
          role="alert"
          className="glass-card flex flex-wrap items-center justify-between gap-2 border-amber-200 bg-amber-50/90 px-3.5 py-2.5 text-caption text-amber-900"
        >
          <span>
            未检测到本机助手，Agent 暂时无法连接。如首次使用，请在终端运行 <code>pnpm run setup</code> 或{' '}
            <code>egoh doctor</code>。
          </span>
          <button
            type="button"
            className="ego-btn shrink-0 !text-caption"
            disabled={pending}
            onClick={() => void run({ type: 'RECONNECT_BRIDGE' })}
          >
            重新连接
          </button>
        </div>
      )}
      {history.length > 0 && (
        <details className="glass-card px-3.5 py-3">
          <summary className="cursor-pointer text-label">Agent 操作记录（{history.length}）</summary>
          {history.map((entry) => (
            <div key={entry.id} className="mt-2 flex items-center gap-2 text-caption">
              <span className="text-slate-500">{new Date(entry.ts).toLocaleTimeString()}</span>
              <span className="min-w-0 flex-1 truncate">
                {entry.spaceAlias || (entry.windowId ? `${term} ${entry.windowId}` : '')}{' '}
                {entry.ok ? entry.summary : '操作未完成'}
              </span>
              {entry.undoId &&
                entry.windowId != null &&
                snapshot.lastUndoByWindow[entry.windowId]?.id === entry.undoId && (
                  <button
                    className="ego-btn !text-caption"
                    disabled={pending}
                    onClick={() => void run({ type: 'UNDO_SPACE', windowId: entry.windowId!, undoId: entry.undoId })}
                  >
                    <RotateCcw size={13} />
                    撤销
                  </button>
                )}
            </div>
          ))}
        </details>
      )}
    </div>
  )
}
