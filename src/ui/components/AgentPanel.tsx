import { Bot, Check, Copy, Plug, Plus, RefreshCw, RotateCcw, Terminal, X } from 'lucide-react'
import { useState } from 'react'
import type { ExtensionSnapshot, SpaceSummary } from '../../shared/types'
import { sendRuntimeMessage } from '../hooks/useEgoHeader'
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
  const [copied, setCopied] = useState<'mcp' | 'cli' | null>(null)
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
  const cliSnippet = `${cli} spaces\n${cli} set --instance ${bridgeStatus.instancePid} --space ${selectedSpace?.windowId} x-tt-env=ppe_fix`

  const copyText = async (kind: 'mcp' | 'cli', text: string) => {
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
              <div className="text-[13px] font-semibold">本机桥接总开关（仅本次浏览器会话）</div>
              <div className="text-[11px] text-slate-500">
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
          <div className="rounded-xl border border-amber-200 bg-amber-50/90 px-2.5 py-1.5 text-[11px] text-amber-900">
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
        </div>
      </div>

      {/* Scoped Authorization Card */}
      <div className="glass-card flex flex-col gap-3 p-3.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-sky-600" />
            <span className="text-[13px] font-semibold">Space 授权与 Header 白名单</span>
          </div>
          {selectedSpace && (
            <label className="inline-flex cursor-pointer items-center gap-2 text-[12px]">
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
            <div className="mb-1.5 text-[11px] text-slate-500">已授权的在线 Spaces（仅限本次会话）：</div>
            <div className="flex flex-wrap gap-1.5">
              {spaces.map((s) => {
                const checked = agentPolicy.allowedWindowIds.includes(s.windowId)
                const label = s.binding?.alias || `Space ${s.windowId.toString().slice(-2)}`
                return (
                  <label
                    key={s.windowId}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-2.5 py-1 text-[12px] ${
                      checked ? 'border-sky-300 bg-sky-50 text-sky-900' : 'border-slate-200 bg-white/80 text-slate-700'
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="ego-checkbox !h-3.5 !w-3.5"
                      checked={checked}
                      onChange={() => void toggleWindowAuth(s.windowId)}
                    />
                    <span>{label}</span>
                    {s.binding?.shortName && (
                      <span className="rounded bg-white/80 px-1 text-[10px] text-slate-500">{s.binding.shortName}</span>
                    )}
                  </label>
                )
              })}
            </div>
          </div>

          <div>
            <div className="mb-1.5 text-[11px] text-slate-500">允许 Agent 修改的 Header 白名单（敏感头永久禁止）：</div>
            <div className="flex flex-wrap gap-1">
              {agentPolicy.allowedHeaders.map((h) => (
                <span
                  key={h}
                  className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px]"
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

      {/* Audit log */}
      <div className="glass-card flex flex-col gap-2 p-3.5">
        <div className="text-[13px] font-semibold">最近操作记录</div>
        {auditLog.length === 0 ? (
          <div className="py-4 text-center text-[12px] text-slate-400">暂无操作记录</div>
        ) : (
          <div className="ego-scroll max-h-[220px] flex flex-col gap-1">
            {auditLog.slice(0, 20).map((entry) => (
              <div
                key={entry.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-white/80 px-2.5 py-1.5 text-[11px]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                      entry.actor === 'user' ? 'bg-slate-100 text-slate-600' : 'bg-sky-100 text-sky-800'
                    }`}
                  >
                    {entry.actor.toUpperCase()}
                  </span>
                  <span className="truncate text-slate-800">
                    {entry.spaceAlias ? `[${entry.spaceAlias}] ` : ''}
                    {entry.summary}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-[10px] text-slate-400">{new Date(entry.ts).toLocaleTimeString()}</span>
                  {entry.undoId && entry.windowId && snapshot.lastUndoByWindow[entry.windowId]?.id === entry.undoId && (
                    <button
                      type="button"
                      className="ego-btn !px-1.5 !py-0.5 !text-[10px]"
                      onClick={() => void handleUndo(entry.windowId, entry.undoId)}
                    >
                      <RotateCcw className="h-3 w-3" /> 撤销
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
