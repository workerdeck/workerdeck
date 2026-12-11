import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Runner } from '@workerdeck/core'
import type { McpServerActionRequest, McpServerActionResponse, McpSignIn } from '@workerdeck/protocol'
import { fail, json, readJsonBody } from '../lib/http.ts'
import type { ServerContext } from '../context.ts'

export async function handleMcp(
  ctx: ServerContext,
  req: IncomingMessage,
  res: ServerResponse,
  runner: Runner,
  serverName?: string,
): Promise<void> {
  if (req.method === 'GET' && serverName === undefined) {
    await listServers(res, runner)
    return
  }
  if (req.method === 'POST' && serverName !== undefined) {
    const body = (await readJsonBody(req, ctx.maxBodyBytes)) as McpServerActionRequest
    const method = body && Object.hasOwn(ACTION_METHOD, body.action) ? ACTION_METHOD[body.action] : undefined
    if (!method) {
      fail(400, `action must be one of ${Object.keys(ACTION_METHOD).join(', ')}`)
    }
    if (body.action === 'callback' && !isHttpUrl(body.url)) {
      fail(400, 'url must be the http(s) address the browser landed on after signing in')
    }
    if (typeof runner[method] !== 'function') {
      fail(501, `this session's engine cannot ${body.action} an MCP server`)
    }
    let signIn: McpSignIn | undefined
    try {
      switch (body.action) {
        case 'reconnect': {
          await runner.reconnectMcpServer?.(serverName)
          break
        }
        case 'enable':
        case 'disable': {
          await runner.setMcpServerEnabled?.(serverName, body.action === 'enable')
          break
        }
        case 'sign-in': {
          signIn = await runner.startMcpSignIn?.(serverName)
          break
        }
        case 'callback': {
          await runner.finishMcpSignIn?.(serverName, body.url)
          break
        }
        case 'sign-out': {
          await runner.signOutMcpServer?.(serverName)
          break
        }
      }
    } catch (error) {
      fail(400, error instanceof Error ? error.message : 'MCP action failed')
    }
    await listServers(res, runner, signIn)
    return
  }
  json(res, 405, { error: 'method not allowed' })
}

const ACTION_METHOD: Record<McpServerActionRequest['action'], keyof Runner> = {
  reconnect: 'reconnectMcpServer',
  enable: 'setMcpServerEnabled',
  disable: 'setMcpServerEnabled',
  'sign-in': 'startMcpSignIn',
  callback: 'finishMcpSignIn',
  'sign-out': 'signOutMcpServer',
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false
  }
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

async function listServers(res: ServerResponse, runner: Runner, signIn?: McpSignIn): Promise<void> {
  const servers = await runner.mcpServers?.()
  if (!servers) {
    fail(501, 'this session does not report MCP servers')
  }
  const answer: McpServerActionResponse = signIn ? { servers, signIn } : { servers }
  json(res, 200, answer)
}
