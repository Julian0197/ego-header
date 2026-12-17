#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_EXTENSION_ID = 'mlgekgcdlfajhigfbmknaopcabeohnka'
export const NATIVE_HOST_NAME = 'com.egoheader.bridge'

// GUI browsers and Agent shells (including sandboxed workspaces) may not have Node on PATH
// or read access to the source checkout. Install a self-contained copy under ~/.ego-header/runtime.
const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const repoScript = fileURLToPath(new URL('./bin/ego-header.mjs', import.meta.url))
const RUNTIME_FILES = [
  'package.json',
  'native/install-host.mjs',
  'native/bin/ego-header.mjs',
  'native/lib/client.mjs',
  'native/lib/ego-space.mjs',
  'native/lib/guide.mjs',
  'native/lib/host.mjs',
  'native/lib/protocol.mjs',
  'native/lib/setup.mjs',
]

export function installedScriptPath(home = os.homedir()) {
  return path.join(home, '.ego-header', 'runtime', 'native', 'bin', 'ego-header.mjs')
}

export function runtimeOriginPath(home = os.homedir()) {
  return path.join(home, '.ego-header', 'runtime', 'origin.json')
}

export function installRuntime(home = os.homedir()) {
  const destRoot = path.join(home, '.ego-header', 'runtime')
  if (path.resolve(repoRoot) !== path.resolve(destRoot)) {
    for (const rel of RUNTIME_FILES) {
      const src = path.join(repoRoot, rel)
      const dst = path.join(destRoot, rel)
      const mode = rel === 'native/bin/ego-header.mjs' || rel === 'native/install-host.mjs' ? 0o755 : 0o644
      writeFileAtomic(dst, fs.readFileSync(src), mode)
    }
    const skillDir = path.join(repoRoot, 'skills', 'ego-header')
    if (fs.existsSync(path.join(skillDir, 'SKILL.md'))) {
      writeFileAtomic(runtimeOriginPath(home), JSON.stringify({ repoRoot, skillDir }, null, 2) + '\n', 0o644)
    }
  }
  return installedScriptPath(home)
}

export function launcher(host = false, node = process.execPath, targetScript = installedScriptPath()) {
  const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'"
  const flag = host ? ' --host' : ''
  if (host) return `#!/bin/sh\nexec ${quote(node)} ${quote(targetScript)}${flag} "$@"\n`
  return (
    `#!/bin/sh\n` +
    `if [ ! -r ${quote(targetScript)} ]; then\n` +
    `  echo '✗ [SANDBOX_BLOCKED] 无法读取 EgoHeader CLI 运行时，请在沙箱外重试（BypassSandbox: true）或重跑 pnpm run setup。' >&2\n` +
    `  echo 'Agent note: egoh needs access outside the default workspace sandbox. Retry this command outside the sandbox (BypassSandbox: true).' >&2\n` +
    `  exit 1\n` +
    `fi\n` +
    `exec ${quote(node)} ${quote(targetScript)} "$@"\n`
  )
}

function legacySingleLauncher(host, node, targetScript) {
  const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'"
  return `#!/bin/sh\nexec ${quote(node)} ${quote(targetScript)}${host ? ' --host' : ''} "$@"\n`
}

export function assertSupportedPlatform() {
  if (process.platform === 'win32') {
    throw new Error('暂不支持在 Windows 上自动安装 Native Host / Shell CLI，请在 macOS 或 Linux 上运行')
  }
}

export function writeFileAtomic(filePath, content, mode) {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}`)
  fs.writeFileSync(tmp, content, mode !== undefined ? { mode } : 'utf8')
  if (mode !== undefined) fs.chmodSync(tmp, mode)
  fs.renameSync(tmp, filePath)
}

// Only migrate generated scripts for this checkout or installed runtime, including pre-Skill hosts.
export function checkLauncher(file, host) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return
  const body = stat.isFile() ? fs.readFileSync(file, 'utf8') : ''
  const singleQuoted = body.match(/^exec '((?:[^']|'\\'')+)' /m)
  const doubleQuoted = body.match(/^exec "(\/[^"\n]+)" /m)
  const node = singleQuoted
    ? singleQuoted[1].replaceAll("'\\''", "'")
    : (doubleQuoted?.[1] ?? process.execPath)
  const installed = installedScriptPath()
  if (
    body === launcher(host, node, installed) ||
    body === launcher(host, node, repoScript) ||
    body === legacySingleLauncher(host, node, installed) ||
    body === legacySingleLauncher(host, node, repoScript)
  )
    return
  if (host && body === `#!/bin/sh\nexec "${node}" "${repoScript}" --host "$@"\n`) return
  throw new Error(`已有自定义启动脚本，未覆盖 ${file}`)
}

export function hostFiles(extensionId = DEFAULT_EXTENSION_ID) {
  if (!/^[a-p]{32}$/.test(extensionId)) throw new Error('无效的扩展 ID')
  const home = os.homedir()
  const launcherPath = path.join(home, '.ego-header', 'native-host-launcher.sh')
  const manifestDir =
    process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts')
      : path.join(home, '.config', 'google-chrome', 'NativeMessagingHosts')
  const manifestPath = path.join(manifestDir, `${NATIVE_HOST_NAME}.json`)
  const manifest = {
    name: NATIVE_HOST_NAME,
    description: 'EgoHeader Native Messaging Bridge (CLI & MCP)',
    path: launcherPath,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${extensionId}/`],
  }
  return { manifestPath, launcherPath, manifest }
}

export function installNativeHost({ extensionId = DEFAULT_EXTENSION_ID } = {}) {
  assertSupportedPlatform()
  const { manifestPath, launcherPath, manifest } = hostFiles(extensionId)
  checkLauncher(launcherPath, true)
  for (const file of [launcherPath, manifestPath]) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (stat && !stat.isFile()) throw new Error(`拒绝覆盖非普通文件 ${file}`)
  }
  installRuntime()
  writeFileAtomic(launcherPath, launcher(true), 0o755)
  writeFileAtomic(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  return { manifestPath, launcherPath, extensionId }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const index = process.argv.indexOf('--extension-id')
  const result = installNativeHost(index < 0 ? {} : { extensionId: process.argv[index + 1] ?? '' })
  console.log('✓ EgoHeader Native Host 已注册', result)
}
