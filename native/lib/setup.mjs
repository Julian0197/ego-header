import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import {
  assertSupportedPlatform,
  checkLauncher,
  hostFiles,
  installNativeHost,
  installRuntime,
  installedScriptPath,
  launcher,
  runtimeOriginPath,
  writeFileAtomic,
} from '../install-host.mjs'
import { sendBridgeCommand } from './client.mjs'
import { version } from './guide.mjs'

function resolveSkillDir() {
  const local = fileURLToPath(new URL('../../skills/ego-header', import.meta.url))
  if (fs.existsSync(path.join(local, 'SKILL.md'))) return local
  try {
    const origin = JSON.parse(fs.readFileSync(runtimeOriginPath(), 'utf8'))
    if (typeof origin?.skillDir === 'string') return origin.skillDir
  } catch {
    // ignore
  }
  return local
}

const skill = resolveSkillDir()
const home = os.homedir()
const wrapper = path.join(home, '.ego-header', 'cli.sh')
const commands = ['ego-header', 'egoh']
const links = [
  ...commands.map((name) => [path.join(home, '.local/bin', name), wrapper]),
  ...['.agents', '.claude'].map((dir) => [path.join(home, dir, 'skills/ego-header'), skill]),
]

function sameLink(file, target) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  return !!stat?.isSymbolicLink() && path.resolve(path.dirname(file), fs.readlinkSync(file)) === target
}

function executable(name) {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const file = path.isAbsolute(name) ? name : path.join(dir, name)
    try {
      fs.accessSync(file, fs.constants.X_OK)
      if (fs.statSync(file).isFile()) return fs.realpathSync(file)
    } catch {
      /* Continue along PATH. */
    }
  }
  return null
}

function contents(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

function parseJsonSafe(raw) {
  if (raw === null) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export function setup({ extensionId } = {}) {
  assertSupportedPlatform()
  // Preflight the entire plan before touching an existing installation.
  fs.accessSync(path.join(skill, 'SKILL.md'), fs.constants.R_OK)
  for (const [file, target] of links) {
    if (fs.lstatSync(file, { throwIfNoEntry: false }) && !sameLink(file, target))
      throw new Error(`已有同名文件，未覆盖 ${file}`)
  }
  checkLauncher(wrapper, false)
  const { manifestPath, manifest } = hostFiles(extensionId)
  const stat = fs.lstatSync(manifestPath, { throwIfNoEntry: false })
  const parsedManifest = stat?.isFile() ? parseJsonSafe(contents(manifestPath)) : null
  if (stat && (!stat.isFile() || !isDeepStrictEqual(parsedManifest, manifest)))
    throw new Error(`已有自定义 Native Host，未覆盖 ${manifestPath}`)
  installNativeHost(extensionId ? { extensionId } : undefined)
  installRuntime()
  writeFileAtomic(wrapper, launcher(), 0o755)
  for (const [file, target] of links) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    if (!sameLink(file, target)) fs.symlinkSync(target, file)
  }
}

export async function doctor({ extensionId } = {}) {
  const { manifestPath, launcherPath, manifest } = hostFiles(extensionId)
  const checks = {
    cli:
      fs.existsSync(installedScriptPath()) &&
      contents(wrapper) === launcher() &&
      links.slice(0, 2).every(([file, target]) => sameLink(file, target)),
    path: fs.existsSync(wrapper) && commands.every((name) => executable(name) === fs.realpathSync(wrapper)),
    codex: sameLink(...links[2]) && !!contents(path.join(skill, 'SKILL.md')),
    claude: sameLink(...links[3]) && !!contents(path.join(skill, 'SKILL.md')),
    nativeHost:
      contents(manifestPath)?.trim() === JSON.stringify(manifest, null, 2) &&
      contents(launcherPath) === launcher(true) &&
      executable(launcherPath) !== null,
  }
  const installed = Object.values(checks).every(Boolean)
  const egoBrowser = !!executable('ego-browser')
  let instances = []
  let bridgeError
  try {
    const data = await sendBridgeCommand('spaces.list')
    instances = (data.instances ?? [data]).map((i) => ({
      instancePid: i.instancePid,
      browser: i.browserName,
      disabled: Boolean(i.agentDisabled),
      authorized: (i.authorizedSpaces ?? []).length,
      total: i.totalOpenSpaces ?? 0,
      legacy: i.strictWindowId === false || (i.authorizedSpaces ?? []).some((s) => !Object.hasOwn(s, 'group')),
    }))
    if (instances.length > 0 && instances.every((i) => i.disabled)) {
      bridgeError = 'AGENT_DISABLED'
    }
  } catch (err) {
    bridgeError = err.code ?? 'BRIDGE_ERROR'
  }
  return {
    version,
    installed,
    checks,
    egoBrowser,
    instances,
    bridgeError,
    ready: installed && instances.some((i) => !i.disabled && i.authorized > 0),
  }
}

export function printDoctor(report) {
  console.log(`EgoHeader v${report.version}`)
  for (const [key, ok] of Object.entries(report.checks)) console.log(ok ? '✓' : '✗', key)
  if (!report.checks.cli || !report.checks.nativeHost)
    console.log('若刚升级 Node 或更换扩展 ID，请在同一仓库重跑 pnpm run setup')
  if (!report.checks.path) console.log('请将 ~/.local/bin 放在 PATH 前面，再运行 egoh doctor')
  console.log('ego-browser CLI（可选）', report.egoBrowser ? '已找到' : '未找到')
  for (const i of report.instances) {
    const unit = i.browser === 'Chrome' ? '窗口' : 'Space'
    console.log(
      i.disabled
        ? `${i.browser ?? '浏览器'} PID ${i.instancePid} · 未开启 Agent 访问`
        : `${i.browser ?? '浏览器'} PID ${i.instancePid} · 已授权 ${i.authorized}/${i.total} 个 ${unit}`
    )
  }
  if (report.instances.some((i) => i.legacy))
    console.log('部分连接未报告组信息或旧版桥接，旧扩展可能不支持暂停。升级前请保留当前配置。')
  if (report.bridgeError) console.log('桥接不可用', report.bridgeError)
  if (!report.ready) console.log('请核对安装结果，在浏览器加载扩展，并在管理页总览中为目标窗口开启「允许 Agent」。')
}
