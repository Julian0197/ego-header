#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_EXTENSION_ID = 'mlgekgcdlfajhigfbmknaopcabeohnka'
export const NATIVE_HOST_NAME = 'com.egoheader.bridge'

export function installNativeHost({ extensionId = DEFAULT_EXTENSION_ID } = {}) {
  const home = os.homedir()
  const binScript = path.resolve(__dirname, 'bin', 'ego-header.mjs')
  const egoHeaderDir = path.join(home, '.ego-header')
  fs.mkdirSync(egoHeaderDir, { recursive: true, mode: 0o700 })

  // Wrapper embeds absolute process.execPath so macOS GUI browsers (which lack nvm/homebrew PATH) always launch Node cleanly
  const launcherPath = path.join(egoHeaderDir, 'native-host-launcher.sh')
  const launcherBody = `#!/bin/sh\nexec "${process.execPath}" "${binScript}" --host "$@"\n`
  fs.writeFileSync(launcherPath, launcherBody, { mode: 0o755 })
  fs.chmodSync(launcherPath, 0o755)
  fs.chmodSync(binScript, 0o755)

  // Phase 0 empirically proved both Ego Lite and Google Chrome read this exact macOS directory
  const manifestDir =
    process.platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support', 'Google', 'Chrome', 'NativeMessagingHosts')
      : path.join(home, '.config', 'google-chrome', 'NativeMessagingHosts')

  fs.mkdirSync(manifestDir, { recursive: true })
  const manifestPath = path.join(manifestDir, `${NATIVE_HOST_NAME}.json`)
  const manifest = {
    name: NATIVE_HOST_NAME,
    description: 'EgoHeader Native Messaging Bridge (CLI & MCP)',
    path: launcherPath,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${extensionId}/`],
  }
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  return { manifestPath, launcherPath, extensionId }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const extIdx = process.argv.indexOf('--extension-id')
  const extId = extIdx >= 0 && process.argv[extIdx + 1] ? process.argv[extIdx + 1] : DEFAULT_EXTENSION_ID
  const res = installNativeHost({ extensionId: extId })
  console.log('✓ EgoHeader Native Host 已注册（同时兼容 ego lite 与 Chrome）：')
  console.log(`  Manifest: ${res.manifestPath}`)
  console.log(`  Launcher: ${res.launcherPath}`)
  console.log(`  Ext ID:   ${res.extensionId}`)
}
