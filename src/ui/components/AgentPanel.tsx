import { Bot, Check, Copy, Plug, Plus, RefreshCw, RotateCcw, Terminal, X } from 'lucide-react'
import { useState } from 'react'
import type { ExtensionSnapshot, SpaceSummary } from '../../shared/types'
import { sendRuntimeMessage } from '../hooks/useEgoHeader'
import { spaceLabel } from '../../shared/groups'
import { GlassSwitch, StatusPill } from './Primitives'

export function AgentPanel({
  snapshot,
  selectedSpace,
  onSnapshot,
}: {
  snapshot: ExtensionSnapshot
  selectedSpace: SpaceSummary | null
  onSnapshot: (next: ExtensionSnapshot) => void
}) {
  const [newHeader, setNewHeader] = useState('')
  const [copied, setCopied] = useState<'mcp' | 'cli' | 'prompt' | null>(null)
  const { agentPolicy, bridgeStatus, spaces, auditLog } = snapshot

  const updatePolicy = async (patch: Partial<typeof agentPolicy>) => {
    const next = await sendRuntimeMessage<ExtensionSnapshot>({
      type: 'UPDATE_AGENT_POLICY',
      patch,
    })
    onSnapshot(next)
  }

  const toggleWindowAuth = async (windowId: number) => {
    const exists = agentPolicy.allowedWindowIds.includes(windowId)
    const nextIds = exists
      ? agentPolicy.allowedWindowIds.filter((id) => id !== windowId)
      : [...agentPolicy.allowedWindowIds, windowId]
    await updatePolicy({ allowedWindowIds: nextIds })
  }

  const addAllowedHeader = async () => {
    const h = newHeader.trim().toLowerCase()
    if (!h) return
    await updatePolicy({ allowedHeaders: [...agentPolicy.allowedHeaders, h] })
    setNewHeader('')
  }

  const removeAllowedHeader = async (name: string) => {
    await updatePolicy({
      allowedHeaders: agentPolicy.allowedHeaders.filter((h) => h !== name),
    })
  }

  const handleReconnect = async () => {
    const next = await sendRuntimeMessage<ExtensionSnapshot>({ type: 'RECONNECT_BRIDGE' })
    onSnapshot(next)
  }

  const handleUndo = async (windowId?: number, undoId?: string) => {
    if (!windowId) return
    const next = await sendRuntimeMessage<ExtensionSnapshot>({
      type: 'UNDO_SPACE',
      windowId,
      undoId,
    })
    onSnapshot(next)
  }

  const mcpSnippet = bridgeStatus.mcpConfig
  const server = mcpSnippet ? JSON.parse(mcpSnippet).mcpServers['ego-header'] : null
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'"
  const cli = server ? `${quote(server.command)} ${quote(server.args[0])}` : ''
  const pid = bridgeStatus.instancePid
  const id = selectedSpace?.windowId
  const cliSnippet = `${cli} spaces\n${cli} get --instance ${pid} --space ${id}`
  const prompt = `用 EgoHeader 检查 instancePid=${pid}、windowId=${id} 的 Space。先确认仍有授权，再告诉我勾选了哪些 Header、Filter、规则状态和覆盖标签数。只读，不修改。`

  const copyText = async (kind: 'mcp' | 'cli' | 'prompt', text: string) => {
    await navigator.clipboard.writeText(text)
    setCopied(kind)
    setTimeout(() => setCopied(null), 1500)
  }

  const isCurrentAuthorized = selectedSpace ? agentPolicy.allowedWindowIds.includes(selectedSpace.windowId) : false

  return (
    <div className="flex flex-col gap-3">
      {/* Global Bridge Card */}
      <div className="glass-card flex flex-col gap-2.5 p-3.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-sky-100 text-sky-700">
              <Plug className="h-4 w-4" />
            </div>
            <div>
              <div className="text-body font-semibold">允许本次会话连接 Agent</div>
              <div className="text-caption text-slate-500">
                Native Host: <code>{bridgeStatus.hostName}</code> · ID:{' '}
                <code>{bridgeStatus.extensionId.slice(0, 12)}...</code>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <StatusPill
              tone={!agentPolicy.enabled ? 'idle' : bridgeStatus.connected ? 'ok' : 'warn'}
              text={!agentPolicy.enabled ? '未启用' : bridgeStatus.connected ? '桥接已连接' : '等待本机助手'}
            />
            {agentPolicy.enabled && (
              <button
                type="button"
                className="ego-btn !px-2 !py-1"
                onClick={() => void handleReconnect()}
                title="重连 Native Host"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            )}
            <GlassSwitch
              checked={agentPolicy.enabled}
              onChange={(v) => void updatePolicy({ enabled: v })}
              label="启用 Agent 本机访问"
            />
          </div>
        </div>

        {bridgeStatus.lastError && agentPolicy.enabled && !bridgeStatus.connected && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/90 px-2.5 py-1.5 text-caption text-amber-900">
            连接提示：{bridgeStatus.lastError}。请先在项目目录运行 <code>pnpm run install:native</code>{' '}
            注册本机助手（ego lite 与 Chrome 共用同一路径）。
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <button
            type="button"
            className="ego-btn"
            disabled={!mcpSnippet}
            title={mcpSnippet ? '复制绝对路径配置' : '请先连接本机助手'}
            onClick={() => mcpSnippet && void copyText('mcp', mcpSnippet)}
          >
            {copied === 'mcp' ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            复制 MCP 配置
          </button>
          <button
            type="button"
            className="ego-btn"
            disabled={!server || !selectedSpace}
            onClick={() => void copyText('cli', cliSnippet)}
          >
            {copied === 'cli' ? (
              <Check className="h-3.5 w-3.5 text-emerald-600" />
            ) : (
              <Terminal className="h-3.5 w-3.5" />
            )}
            复制 CLI 示例命令
          </button>
          <button
            type="button"
            className="ego-btn"
            disabled={!bridgeStatus.connected || !pid || !isCurrentAuthorized}
            title="复制含当前窗口 ID 的只读检查指令，粘贴给 Agent"
            onClick={() => void copyText('prompt', prompt)}
          >
            {copied === 'prompt' ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Bot className="h-3.5 w-3.5" />}
            {copied === 'prompt' ? '已复制' : '复制给 Agent'}
          </button>
        </div>
      </div>

      {/* Scoped Authorization Card */}
      <div className="glass-card flex flex-col gap-3 p-3.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-sky-600" />
            <span className="text-body font-semibold">Space 授权与 Header 白名单</span>
          </div>
          {selectedSpace && (
            <label className="inline-flex cursor-pointer items-center gap-2 text-label">
              <span>允许 Agent 操作当前 Space</span>
              <GlassSwitch
                checked={isCurrentAuthorized}
                onChange={() => void toggleWindowAuth(selectedSpace.windowId)}
                disabled={!agentPolicy.enabled}
              />
            </label>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div>
            <div className="mb-1.5 text-caption text-slate-500">
              已授权 {spaces.filter((s) => s.agentAllowed).length} / {spaces.length} 个 Space
            </div>
            <div className="flex flex-wrap gap-1.5">
              {spaces.map((s) => {
                const checked = agentPolicy.allowedWindowIds.includes(s.windowId)
                const label = spaceLabel(s)
                return (
                  <label
                    key={s.windowId}
                    title={spaceLabel(s, true)}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-2.5 py-1 text-label ${
                      checked ? 'border-sky-300 bg-sky-50 text-sky-900' : 'border-slate-200 bg-white/80 text-slate-700'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="ego-checkbox !h-3.5 !w-3.5"
                      aria-label={spaceLabel(s, true)}
                      checked={checked}
                      onChange={() => void toggleWindowAuth(s.windowId)}
                    />
                    <span className="max-w-[220px] truncate">{label}</span>
                  </label>
                )
              })}
            </div>
            <p className="mt-2 text-caption text-slate-600">
              勾选后 Agent 才能看到该窗口。用铅笔命名后可直接说「检查资金的 Header」。重启后需重新命名和授权。
            </p>
          </div>

          <div>
            <div className="mb-1.5 text-caption text-slate-500">允许 Agent 修改的 Header</div>
            <div className="flex flex-wrap gap-1">
              {agentPolicy.allowedHeaders.map((h) => (
                <span
                  key={h}
                  className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2 py-0.5 text-caption"
                >
                  {h}
                  <button
                    type="button"
                    onClick={() => void removeAllowedHeader(h)}
                    className="cursor-pointer border-0 bg-transparent p-0 text-slate-400 hover:text-rose-600"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
            <div className="mt-1.5 flex gap-1.5">
              <input
                type="text"
                value={newHeader}
                onChange={(e) => setNewHeader(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void addAllowedHeader()}
                placeholder="新增允许头名，如 x-tt-env"
                className="ego-input flex-1"
              />
              <button type="button" className="ego-btn" onClick={() => void addAllowedHeader()}>
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {auditLog.length > 0 && (
        <details className="glass-card px-3.5 py-2.5">
          <summary className="cursor-pointer text-label text-slate-600">
            最近操作（{Math.min(20, auditLog.length)}）
          </summary>
          <div className="ego-scroll mt-2 max-h-[220px] flex flex-col gap-1">
            {auditLog.slice(0, 20).map((entry) => (
              <div
                key={entry.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-white/80 px-2.5 py-1.5 text-caption"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-micro ${
                      entry.actor === 'user' ? 'bg-slate-100 text-slate-600' : 'bg-sky-100 text-sky-800'
                    }`}
                  >
                    {entry.actor === 'user' ? '手动' : entry.actor.toUpperCase()}
                  </span>
                  <span className="truncate text-slate-800">
                    {entry.windowId != null && '[' + (entry.spaceAlias || 'Space ' + entry.windowId) + '] '}
                    {entry.summary}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-micro text-slate-400">{new Date(entry.ts).toLocaleTimeString()}</span>
                  {entry.undoId && entry.windowId && snapshot.lastUndoByWindow[entry.windowId]?.id === entry.undoId && (
                    <button
                      type="button"
                      className="ego-btn !px-1.5 !py-0.5 !text-micro"
                      onClick={() => void handleUndo(entry.windowId, entry.undoId)}
                    >
                      <RotateCcw className="h-3 w-3" /> 撤销
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  )
}
