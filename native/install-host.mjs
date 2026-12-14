#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const DEFAULT_EXTENSION_ID = 'mlgekgcdlfajhigfbmknaopcabeohnka'
export const NATIVE_HOST_NAME = 'com.egoheader.bridge'

// GUI browsers and Agent shells may not have Node on PATH.
const script = fileURLToPath(new URL('./bin/ego-header.mjs', import.meta.url))
export function launcher(host = false, node = process.execPath) {
  const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'"
  return `#!/bin/sh\nexec ${quote(node)} ${quote(script)}${host ? ' --host' : ''} "$@"\n`
}

// Only migrate generated scripts for this checkout, including pre-Skill hosts.
export function checkLauncher(file, host) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return
  const body = stat.isFile() ? fs.readFileSync(file, 'utf8') : ''
  const node = body.match(/^#!\/bin\/sh\nexec ['"](\/[^'"\n]+)['"] /)?.[1] ?? process.execPath
  if (body === launcher(host, node)) return
  if (host && body === `#!/bin/sh\nexec "${node}" "${script}" --host "$@"\n`) return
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
  const { manifestPath, launcherPath, manifest } = hostFiles(extensionId)
  checkLauncher(launcherPath, true)
  for (const file of [launcherPath, manifestPath]) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (stat && !stat.isFile()) throw new Error(`拒绝覆盖非普通文件 ${file}`)
  }
  fs.writeFileSync(launcherPath, launcher(true), { mode: 0o755 })
  fs.chmodSync(launcherPath, 0o755)
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  return { manifestPath, launcherPath, extensionId }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const index = process.argv.indexOf('--extension-id')
  const result = installNativeHost(index < 0 ? {} : { extensionId: process.argv[index + 1] ?? '' })
  console.log('✓ EgoHeader Native Host 已注册', result)
}
