import readline from 'node:readline'
import { sendBridgeCommand } from './client.mjs'

const TOOLS = [
  {
    name: 'ego_header_spaces',
    description: '列出当前在线且已授权给 Agent 的 Ego Lite / Chrome Spaces、当前小流量 Header 配置及可用预设。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'ego_header_get',
    description: '读取指定 Space 当前的请求头配置、版本号与规则安装状态（敏感头值已脱敏）。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string', description: 'Space 别名、短名或 windowId（仅一个已授权 Space 时可省略）' },
      },
    },
  },
  {
    name: 'ego_header_use',
    description: '将指定 Space 切换到某个泳道预设，或传 "off" 解除绑定。仅影响该 Space，其他 Space 不变。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string', description: 'Space 别名或 windowId' },
        preset: { type: 'string', description: '预设名称、短名、ID，或 "off" 关闭' },
        expectedRev: { type: 'number', description: '可选：乐观锁版本号，防止并发覆盖' },
      },
      required: ['preset'],
    },
  },
  {
    name: 'ego_header_set',
    description: '修改指定 Space 的一个或多个白名单小流量请求头（如 x-tt-env、x-use-ppe），自动实时下发 DNR 规则。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string', description: 'Space 别名或 windowId' },
        headers: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              value: { type: 'string' },
            },
            required: ['name', 'value'],
          },
        },
        domains: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：更新该 Space 的生效域名列表',
        },
        expectedRev: { type: 'number' },
      },
      required: ['headers'],
    },
  },
  {
    name: 'ego_header_unset',
    description: '从指定 Space 移除一个或多个白名单请求头。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string' },
        names: { type: 'array', items: { type: 'string' } },
        expectedRev: { type: 'number' },
      },
      required: ['names'],
    },
  },
  {
    name: 'ego_header_open',
    description:
      '在指定 Space 中先安装并校验该 Space 的 DNR 规则，再受控打开目标 HTTP(S) URL，未命中主文档规则时中止导航。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string' },
        url: { type: 'string', description: '要打开的 HTTP(S) URL' },
        active: { type: 'boolean', description: '是否切到前台，默认 false' },
      },
      required: ['url'],
    },
  },
  {
    name: 'ego_header_undo',
    description: '仅撤销指定 Space 最新的 Agent 变更，可用 undoId 核对版本。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string' },
        undoId: { type: 'string' },
      },
    },
  },
  {
    name: 'ego_header_site_summary',
    description:
      '查看指定 Space 当前活跃页面的脱敏站点数据摘要（Cookie 数量/会话属性与 Storage 键名及大小，不含凭据明文）。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string' },
        tabId: { type: 'number' },
      },
    },
  },
]

for (const tool of TOOLS) {
  tool.inputSchema.properties.instancePid = {
    type: 'integer',
    minimum: 1,
    description: '由 spaces 返回的本机桥接实例 PID，用于区分重名 Space',
  }
}

function reply(stdout, id, result) {
  stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
}

function replyError(stdout, id, code, message) {
  stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`)
}

export async function handleMcpRequest(req, options = {}) {
  if (req.method === 'initialize') {
    return {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'ego-header', version: '0.1.0' },
    }
  }
  if (req.method === 'tools/list') {
    return { tools: TOOLS }
  }
  if (req.method === 'tools/call') {
    const name = req.params?.name
    const args = req.params?.arguments || {}
    const callOpts = { actor: 'mcp', hostsDir: options.hostsDir, instancePid: args.instancePid }

    let data
    switch (name) {
      case 'ego_header_spaces':
        data = await sendBridgeCommand('spaces.list', {}, callOpts)
        break
      case 'ego_header_get':
        data = await sendBridgeCommand('headers.get', { space: args.space }, callOpts)
        break
      case 'ego_header_use':
        data = await sendBridgeCommand(
          'headers.use',
          { space: args.space, preset: args.preset, expectedRev: args.expectedRev },
          callOpts
        )
        break
      case 'ego_header_set':
        data = await sendBridgeCommand(
          'headers.set',
          { space: args.space, headers: args.headers, domains: args.domains, expectedRev: args.expectedRev },
          callOpts
        )
        break
      case 'ego_header_unset':
        data = await sendBridgeCommand(
          'headers.unset',
          {
            space: args.space,
            headers: (args.names || []).map((n) => ({ name: n })),
            expectedRev: args.expectedRev,
          },
          callOpts
        )
        break
      case 'ego_header_open':
        data = await sendBridgeCommand('open', { space: args.space, url: args.url, active: args.active }, callOpts)
        break
      case 'ego_header_undo':
        data = await sendBridgeCommand('undo', { space: args.space, undoId: args.undoId }, callOpts)
        break
      case 'ego_header_site_summary':
        data = await sendBridgeCommand('site.summary', { space: args.space, tabId: args.tabId }, callOpts)
        break
      default:
        throw new Error(`Unknown tool: ${name}`)
    }

    return {
      content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
    }
  }
  return null
}

export function startMcpServer({ stdin = process.stdin, stdout = process.stdout, hostsDir } = {}) {
  const rl = readline.createInterface({ input: stdin, crlfDelay: Infinity })
  rl.on('line', async (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let req
    try {
      req = JSON.parse(trimmed)
    } catch {
      return
    }
    if (req.id === undefined) return // notification (e.g. notifications/initialized)

    try {
      const result = await handleMcpRequest(req, { hostsDir })
      if (result !== null) {
        reply(stdout, req.id, result)
      } else {
        replyError(stdout, req.id, -32601, `Method not found: ${req.method}`)
      }
    } catch (err) {
      reply(stdout, req.id, {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              { ok: false, code: err.code || 'TOOL_ERROR', error: err.message || String(err) },
              null,
              2
            ),
          },
        ],
      })
    }
  })
}
