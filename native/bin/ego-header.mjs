#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { installNativeHost } from '../install-host.mjs'
import { sendBridgeCommand as sendCommand } from '../lib/client.mjs'
import { startNativeHost, mcpConfig } from '../lib/host.mjs'
import { startMcpServer } from '../lib/mcp.mjs'

const args = process.argv.slice(2)

if (args.includes('--host')) {
  startNativeHost()
} else if (args.includes('--mcp')) {
  startMcpServer()
} else {
  runCli(args).catch((err) => {
    const out = { ok: false, code: err.code || 'CLI_ERROR', error: err.message || String(err) }
    if (args.includes('--json')) {
      console.error(JSON.stringify(out, null, 2))
    } else {
      console.error(`✗ [${out.code}] ${out.error}`)
    }
    process.exit(1)
  })
}

function getFlag(argv, name) {
  const idx = argv.indexOf(name)
  if (idx >= 0 && idx + 1 < argv.length) return argv[idx + 1]
  return undefined
}

function getAllFlags(argv, name) {
  const res = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === name && i + 1 < argv.length) res.push(argv[i + 1])
  }
  return res
}

function printHelp() {
  console.log(`EgoHeader CLI — ModHeader for Ego Lite

Usage (可用 --instance <PID> 指定实例，set/unset/use/pause/resume 可用 --rev <版本号> 防止覆盖):
  ego-header spaces [--json]                              列出所有已授权的在线 Space
  ego-header get [--space <id|alias>] [--json]            查看指定 Space 的 Header 配置
  ego-header use [--space <id|alias>] <preset|off>        切换组或解除绑定
  ego-header pause|resume [--space <id|alias>]            暂停或恢复，保留输入与勾选
  ego-header set [--space <id|alias>] key=val [...]       设置一个或多个白名单 Header
  ego-header unset [--space <id|alias>] key [...]         移除一个或多个白名单 Header
  ego-header apply-file [--space <id|alias>] <file.json>  从声明式 JSON 文件应用配置
  ego-header open [--space <id|alias>] <url> [--active]   先装规则再受控打开页面
  ego-header undo [--space <id|alias>] [--ref <undoId>]   撤销上一次变更
  ego-header site [--space <id|alias>] [--json]           查看脱敏站点数据摘要
  ego-header install-host [--extension-id <id>]           注册 Native Messaging Host (ego lite + Chrome)
  ego-header mcp-config                                   打印 MCP Server JSON 配置
  ego-header --mcp                                        以 MCP stdio 模式启动
`)
}

async function runCli(argv) {
  const cmd = argv[0]
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    printHelp()
    return
  }

  const instance = argv.indexOf('--instance')
  const instancePid = instance === -1 ? undefined : Number(argv.splice(instance, 2)[1])
  if (instancePid !== undefined && (!Number.isSafeInteger(instancePid) || instancePid <= 0))
    throw new Error('--instance 需要有效的实例 PID')
  const sendBridgeCommand = (cmd, params) => sendCommand(cmd, params, { instancePid })
  const space = getFlag(argv, '--space')
  const revRaw = getFlag(argv, '--rev')
  const expectedRev = revRaw !== undefined ? Number(revRaw) : undefined
  if (argv.includes('--rev') && (!Number.isSafeInteger(expectedRev) || expectedRev < 0))
    throw new Error('--rev 需要非负整数版本号')
  const domains = getAllFlags(argv, '--domain')
  const asJson = argv.includes('--json')

  const printOut = (data) => {
    console.log(JSON.stringify(data, null, 2))
  }

  switch (cmd) {
    case 'install-host': {
      const extId = getFlag(argv, '--extension-id')
      const res = installNativeHost(extId ? { extensionId: extId } : undefined)
      printOut({ ok: true, ...res })
      return
    }

    case 'mcp-config': {
      printOut(mcpConfig())
      return
    }

    case 'spaces': {
      const data = await sendBridgeCommand('spaces.list', {})
      if (asJson) {
        printOut(data)
        return
      }
      for (const i of data.instances ?? [data]) {
        const spaces = i.authorizedSpaces
        console.log(
          `${i.browserName || '浏览器'} PID ${i.instancePid} · 已授权 ${spaces.length}/${i.totalOpenSpaces} 个 Space`
        )
        for (const s of spaces) {
          const state = s.paused ? '已暂停' : s.ruleInstalled ? '已安装' : '未安装规则'
          const checked = (s.headers || [])
            .filter((h) => h.enabled)
            .map((h) => h.name)
            .join(', ')
          console.log(
            `[${i.instancePid}/${s.windowId}] ${s.alias} | ${s.group || s.shortName || '默认组'} | ${state} | rev=${s.revision} | 覆盖 ${s.coveredTabCount}/${s.tabCount} | 勾选 ${checked || '无'}`
          )
        }
      }
      if (!data.authorizedSpaces.length) console.log('请在 EgoHeader → Agent 勾选要授权的 Space。')
      return
    }

    case 'pause':
    case 'resume':
      printOut(await sendBridgeCommand('headers.pause', { space, paused: cmd === 'pause', expectedRev }))
      return

    case 'get': {
      const data = await sendBridgeCommand('headers.get', { space })
      printOut(data)
      return
    }

    case 'use': {
      const preset =
        getFlag(argv, '--preset') ||
        argv.slice(1).find((a, i, arr) => !a.startsWith('-') && arr[i - 1] !== '--space' && arr[i - 1] !== '--rev')
      if (!preset) throw new Error('请指定组名或 off，例如 ego-header use --space 结算 回归组')
      const data = await sendBridgeCommand('headers.use', { space, preset, expectedRev })
      printOut(data)
      return
    }

    case 'set': {
      const pairs = []
      for (let i = 1; i < argv.length; i++) {
        const token = argv[i]
        if (token === '--space' || token === '--rev' || token === '--domain') {
          i++
          continue
        }
        if (token.startsWith('--')) continue
        const eq = token.indexOf('=')
        if (eq > 0) {
          pairs.push({ name: token.slice(0, eq), value: token.slice(eq + 1) })
        }
      }
      if (pairs.length === 0)
        throw new Error('请提供至少一个 key=value，例如: ego-header set --space A x-tt-env=ppe_fix')
      const data = await sendBridgeCommand('headers.set', {
        space,
        headers: pairs,
        domains: domains.length > 0 ? domains : undefined,
        expectedRev,
      })
      printOut(data)
      return
    }

    case 'unset': {
      const names = []
      for (let i = 1; i < argv.length; i++) {
        const token = argv[i]
        if (token === '--space' || token === '--rev') {
          i++
          continue
        }
        if (!token.startsWith('--')) names.push({ name: token })
      }
      if (names.length === 0) throw new Error('请提供要移除的 Header 名称')
      const data = await sendBridgeCommand('headers.unset', { space, headers: names, expectedRev })
      printOut(data)
      return
    }

    case 'apply-file': {
      const fileArg = argv.slice(1).find((a, i, arr) => !a.startsWith('-') && arr[i - 1] !== '--space')
      if (!fileArg) throw new Error('请提供 JSON 文件路径')
      const content = fs.readFileSync(path.resolve(fileArg), 'utf8')
      const data = await sendBridgeCommand('headers.applyFile', { space, content })
      printOut(data)
      return
    }

    case 'open': {
      const url =
        getFlag(argv, '--url') || argv.slice(1).find((a, i, arr) => !a.startsWith('-') && arr[i - 1] !== '--space')
      if (!url) throw new Error('请提供要打开的 URL')
      const data = await sendBridgeCommand('open', { space, url, active: argv.includes('--active') })
      printOut(data)
      return
    }

    case 'undo': {
      const undoId = getFlag(argv, '--ref')
      const data = await sendBridgeCommand('undo', { space, undoId })
      printOut(data)
      return
    }

    case 'site': {
      const data = await sendBridgeCommand('site.summary', { space })
      printOut(data)
      return
    }

    default:
      throw new Error(`未知子命令: ${cmd}（运行 ego-header --help 查看帮助）`)
  }
}
