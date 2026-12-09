import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { errorMessage, type McpServerConfigWire } from '@workerdeck/protocol'
import type { GatewayToolOutput, GatewayToolSpec } from '../../lib/gateway-tools.ts'

export const ACP_TOOL_SERVER_NAME = 'workerdeck'
const AGENT_TOOL_PREFIX = `mcp_${ACP_TOOL_SERVER_NAME}_`
const MCP_PROTOCOL_VERSION = '2025-06-18'
const MAX_BODY_BYTES = 8 * 1024 * 1024

export type AcpToolHost = {
  specs(): GatewayToolSpec[]
  call(name: string, args: unknown, signal: AbortSignal): Promise<GatewayToolOutput | undefined>
}

export type AcpHttpMcpServer = { type: 'http'; name: string; url: string; headers: Array<{ name: string; value: string }> }

export type AcpMcpServer =
  | AcpHttpMcpServer
  | { type: 'sse'; name: string; url: string; headers: Array<{ name: string; value: string }> }
  | { name: string; command: string; args: string[]; env: Array<{ name: string; value: string }> }

export type AcpToolServer = { readonly declaration: AcpHttpMcpServer; close(): void }

type RpcMessage = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }

function pairs(record: Record<string, string> | undefined): Array<{ name: string; value: string }> {
  return Object.entries(record ?? {}).map(([name, value]) => ({ name, value }))
}

// A request's own server never takes the gateway's name: the gateway's tools would vanish behind it.
export function acpMcpServers(servers: Record<string, McpServerConfigWire> | undefined): AcpMcpServer[] {
  return Object.entries(servers ?? {})
    .filter(([name]) => name !== ACP_TOOL_SERVER_NAME)
    .map(([name, wire]): AcpMcpServer => {
      if (wire.type === 'http' || wire.type === 'sse') {
        return { type: wire.type, name, url: wire.url, headers: pairs(wire.headers) }
      }
      return { name, command: wire.command, args: wire.args ?? [], env: pairs(wire.env) }
    })
}

// agy names a tool of the declared server `mcp_<server>_<tool>`.
export function gatewayToolOf(agentToolName: string | undefined): string | undefined {
  return agentToolName?.startsWith(AGENT_TOOL_PREFIX) ? agentToolName.slice(AGENT_TOOL_PREFIX.length) : undefined
}

const CALL_MCP_TOOL = 'call_mcp_tool'

function unquoted(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  if (value.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(value)
      return typeof parsed === 'string' ? parsed : undefined
    } catch {
      return undefined
    }
  }
  return value
}

function argumentsOf(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value
  }
  try {
    return JSON.parse(value)
  } catch {
    return {}
  }
}

// agy 1.5 sends every MCP call as `call_mcp_tool { ServerName, ToolName, Arguments }`, values sometimes JSON-encoded.
export function mcpCallOf(call: { name?: string; rawInput?: unknown } | undefined): { name?: string; rawInput?: unknown } {
  const raw = call?.rawInput
  if (call?.name !== CALL_MCP_TOOL || typeof raw !== 'object' || raw === null) {
    return { name: call?.name, rawInput: raw }
  }
  const wrapped = raw as Record<string, unknown>
  const server = unquoted(wrapped.ServerName)
  const tool = unquoted(wrapped.ToolName)
  if (!server || !tool) {
    return { name: call.name, rawInput: raw }
  }
  return { name: `mcp_${server}_${tool}`, rawInput: argumentsOf(wrapped.Arguments) }
}

// ACP has no client-defined tools, so the gateway's tools reach the agent as an MCP server of its own: loopback only,
// one per runner, Streamable HTTP answered with plain JSON. The random path and the bearer token are the same secret.
export async function startAcpToolServer(host: AcpToolHost): Promise<AcpToolServer> {
  const token = randomBytes(32).toString('base64url')
  const expected = Buffer.from(`Bearer ${token}`)
  const inflight = new Set<AbortController>()
  const server = createServer((req, res) => {
    if (req.url !== `/${token}` || !authorized(req.headers.authorization, expected)) {
      res.writeHead(404).end()
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' }).end()
      return
    }
    const abort = new AbortController()
    inflight.add(abort)
    res.on('close', () => {
      inflight.delete(abort)
      if (!res.writableFinished) {
        abort.abort()
      }
    })
    void readBody(req)
      .then((body) => answer(host, body, abort.signal))
      .then(
        (reply) => respond(res, reply),
        (error: unknown) => respond(res, { jsonrpc: '2.0', id: null, error: { code: -32700, message: errorMessage(error) } }),
      )
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  server.unref()
  const { port } = server.address() as AddressInfo
  return {
    declaration: {
      type: 'http',
      name: ACP_TOOL_SERVER_NAME,
      url: `http://127.0.0.1:${port}/${token}`,
      headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
    },
    close: () => {
      for (const abort of inflight) {
        abort.abort()
      }
      server.closeAllConnections()
      server.close()
    },
  }
}

function authorized(header: string | undefined, expected: Buffer): boolean {
  const got = Buffer.from(header ?? '')
  return got.length === expected.length && timingSafeEqual(got, expected)
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function respond(res: ServerResponse, reply: unknown): void {
  if (res.destroyed) {
    return
  }
  if (reply === undefined) {
    res.writeHead(202).end()
    return
  }
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply))
}

async function answer(host: AcpToolHost, body: string, signal: AbortSignal): Promise<unknown> {
  const message = JSON.parse(body) as RpcMessage
  if (typeof message !== 'object' || message === null || Array.isArray(message) || typeof message.method !== 'string') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'expected one JSON-RPC request' } }
  }
  if (message.id === undefined || message.id === null) {
    return undefined
  }
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: message.id, result })
  const params = message.params ?? {}
  switch (message.method) {
    case 'initialize': {
      const requested = params.protocolVersion
      return reply({
        protocolVersion: typeof requested === 'string' ? requested : MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: ACP_TOOL_SERVER_NAME, title: 'WorkerDeck', version: '1' },
      })
    }
    case 'ping': {
      return reply({})
    }
    case 'tools/list': {
      return reply({ tools: host.specs() })
    }
    case 'tools/call': {
      const name = typeof params.name === 'string' ? params.name : ''
      const output = await host.call(name, params.arguments ?? {}, signal).catch(
        (error: unknown): GatewayToolOutput => ({ text: errorMessage(error), isError: true }),
      )
      if (!output) {
        return { jsonrpc: '2.0', id: message.id, error: { code: -32602, message: `unknown tool '${name}'` } }
      }
      return reply({ content: [{ type: 'text', text: output.text }], isError: output.isError })
    }
    default: {
      return { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `method '${message.method}' not found` } }
    }
  }
}
