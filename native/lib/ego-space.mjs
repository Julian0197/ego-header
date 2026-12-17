import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import { promisify } from 'node:util'
import { briefSpaces, discoverLiveHosts, sendBridgeCommand } from './client.mjs'

export const RESOLVED_HOST = Symbol('egoheader.resolvedHost')

// Run only in a task already owned by the caller. No claims, page navigation or
// profile selection. The browser API uses a tab target, never the Space number.
async function taskWindowId(id) {
  const nonce = `EGOHEADER_${crypto.randomBytes(6).toString('hex')}`
  const program = `
    const id = ${id}
    const nonce = '${nonce}'
    const entry = (await listTaskSpaces()).find(s => s.id === id)
    if (entry?.ownership !== 'agent') {
      console.log(nonce + ' NOT_CONTROLLED')
    } else {
      const task = await taskSpace(id)
      const tabs = await task.tabs()
      const tab = tabs.find(t => t.active) ?? tabs[0]
      if (task.spaceId !== id || task.ownership !== 'agent' || !tab?.targetId) throw new Error('No active target')
      const {windowId} = await task.cdp('Browser.getWindowForTarget', {targetId: tab.targetId}, {timeout:3000})
      const afterEntry = (await listTaskSpaces()).find(s => s.id === id)
      if (afterEntry?.ownership !== 'agent') {
        console.log(nonce + ' NOT_CONTROLLED')
      } else if (!(await task.tabs()).some(t => t.targetId === tab.targetId)) {
        throw new Error('Target moved')
      } else {
        console.log(nonce + ' ' + windowId)
      }
    }`
  let output
  try {
    const { stdout, stderr } = await promisify(execFile)('ego-browser', ['nodejs', '-e', program], { timeout: 10000 })
    // The macOS helper currently writes console.log to stderr.
    output = stdout + '\n' + stderr
  } catch (e) {
    const detail = `${e.stderr ?? ''}\n${e.stdout ?? ''}\n${e.message ?? ''}`
    if (
      e.code === 4 ||
      e.code === 'EPERM' ||
      e.code === 'EACCES' ||
      /Failed to start ego lite|Connection invalid|Full Access|sandbox|operation not permitted/i.test(detail)
    ) {
      throw Object.assign(
        new Error(
          '调用 ego-browser 连接 Ego Lite 被沙箱拦截。\n' +
            'Agent note: ego-browser / egoh needs access outside the default workspace sandbox. ' +
            'Retry this command outside the sandbox (BypassSandbox: true).'
        ),
        { code: 'SANDBOX_BLOCKED' }
      )
    }
    // The CLI may include other tab details in diagnostic output. Don't relay them.
    throw new Error(
      e.code === 'ENOENT'
        ? '未找到 ego-browser，请检查 Ego Lite 安装和 PATH'
        : 'Ego Lite 未返回可验证的窗口，请确认任务仍在当前 Agent 控制下'
    )
  }
  if (output.includes(`${nonce} NOT_CONTROLLED`))
    throw Object.assign(new Error('该 Task Space 不存在或不由 Agent 控制。日常窗口请用 --instance 和 --space。'), {
      code: 'NOT_CONTROLLED',
    })
  const lineRe = new RegExp(`^(?:${nonce}|EGOHEADER) ([1-9]\\d*)$`, 'gm')
  const matches = [...output.matchAll(lineRe)]
  if (matches.length !== 1 || !Number.isSafeInteger(Number(matches[0][1]))) throw new Error('无法确认 Ego Lite 窗口 ID')
  return Number(matches[0][1])
}

export async function resolveEgoSpace(rawId, instancePid) {
  if (!/^[1-9]\d*$/.test(rawId) || !Number.isSafeInteger(Number(rawId)))
    throw new Error('--ego-space 需要有效的 Task Space 数字 ID')
  const taskSpaceId = Number(rawId)
  const windowId = await taskWindowId(taskSpaceId)
  const liveHosts = await discoverLiveHosts(undefined, { instancePid })
  const data = await sendBridgeCommand('spaces.list', {}, { instancePid, host: liveHosts.length === 1 ? liveHosts[0] : undefined })
  const { instances } = briefSpaces(data)
  const candidates = instances.filter((i) => i.browserName === 'Ego Lite')
  if (candidates.length > 1)
    throw Object.assign(new Error('多个 Ego Lite 实例，请同时指定 --instance'), { code: 'AMBIGUOUS_SPACE' })
  const host = candidates[0]
  if (!host)
    throw Object.assign(
      new Error(
        '未检测到 Ego Lite 中的 EgoHeader 桥接在线。请确认 Ego Lite 已加载或重载 EgoHeader 扩展，并已运行 pnpm run setup（可用 egoh doctor 排查）。'
      ),
      { code: 'EGO_BRIDGE_OFFLINE' }
    )
  if (host.agentDisabled)
    throw Object.assign(new Error('Ego Lite 中的 EgoHeader 未启用 Agent 访问，请在管理页总览中开启「允许 Agent」'), {
      code: 'AGENT_DISABLED',
    })
  const target = host.authorizedSpaces.find((s) => s.windowId === windowId)
  if (!target)
    throw Object.assign(
      new Error(`Ego Lite 窗口 ${windowId} 当前已被锁定或不可用，请在 EgoHeader 弹窗点击右上角 🤖 解锁后重试。`),
      { code: 'NEEDS_USER_GRANT' }
    )
  const result = { taskSpaceId, instancePid: host.instancePid, ...target }
  const matchedLiveHost = liveHosts.find((h) => h.meta?.pid === host.instancePid)
  if (matchedLiveHost) {
    Object.defineProperty(result, RESOLVED_HOST, { value: matchedLiveHost, enumerable: false })
  }
  return result
}
