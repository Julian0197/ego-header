import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { briefSpaces, sendBridgeCommand } from './client.mjs'

// Run only in a task already owned by the caller. No claims, page navigation or
// profile selection. The browser API uses a tab target, never the Space number.
async function taskWindowId(id) {
  const program = `
    const id = ${id}
    const entry = (await listTaskSpaces()).find(s => s.id === id)
    if (entry?.ownership !== 'agent') {
      console.log('EGOHEADER NOT_CONTROLLED')
    } else {
      const task = await taskSpace(id)
      const tabs = await task.tabs()
      const tab = tabs.find(t => t.active) ?? tabs[0]
      if (task.spaceId !== id || task.ownership !== 'agent' || !tab?.targetId) throw new Error('No active target')
      const {windowId} = await task.cdp('Browser.getWindowForTarget', {targetId: tab.targetId}, {timeout:3000})
      if (!(await task.tabs()).some(t => t.targetId === tab.targetId)) throw new Error('Target moved')
      console.log('EGOHEADER ' + windowId)
    }`
  let output
  try {
    const { stdout, stderr } = await promisify(execFile)('ego-browser', ['nodejs', '-e', program], { timeout: 10000 })
    // The macOS helper currently writes console.log to stderr.
    output = stdout + '\n' + stderr
  } catch (e) {
    // The CLI may include other tab details in diagnostic output. Don't relay them.
    throw new Error(
      e.code === 'ENOENT'
        ? '未找到 ego-browser，请检查 Ego Lite 安装和 PATH'
        : 'Ego Lite 未返回可验证的窗口，请确认任务仍在当前 Agent 控制下'
    )
  }
  if (output.includes('EGOHEADER NOT_CONTROLLED'))
    throw Object.assign(new Error('该 Task Space 不存在或不由 Agent 控制。日常窗口请用 --instance 和 --space。'), {
      code: 'NOT_CONTROLLED',
    })
  const matches = [...output.matchAll(/^EGOHEADER ([1-9]\d*)$/gm)]
  if (matches.length !== 1 || !Number.isSafeInteger(Number(matches[0][1]))) throw new Error('无法确认 Ego Lite 窗口 ID')
  return Number(matches[0][1])
}

export async function resolveEgoSpace(rawId, instancePid) {
  if (!/^[1-9]\d*$/.test(rawId) || !Number.isSafeInteger(Number(rawId)))
    throw new Error('--ego-space 需要有效的 Task Space 数字 ID')
  const taskSpaceId = Number(rawId)
  const windowId = await taskWindowId(taskSpaceId)
  const { instances } = briefSpaces(await sendBridgeCommand('spaces.list', {}, { instancePid }))
  const candidates = instances.filter((i) => i.browserName === 'Ego Lite')
  if (candidates.length > 1)
    throw Object.assign(new Error('多个 Ego Lite 实例，请同时指定 --instance'), { code: 'AMBIGUOUS_SPACE' })
  const host = candidates[0]
  const target = host?.authorizedSpaces.find((s) => s.windowId === windowId)
  if (!target)
    throw Object.assign(new Error(`未找到已授权的 Ego Lite 窗口 ${windowId}，请核对实例并在 Agent 页手动授权。`), {
      code: 'NEEDS_USER_GRANT',
    })
  return { taskSpaceId, instancePid: host.instancePid, ...target }
}
