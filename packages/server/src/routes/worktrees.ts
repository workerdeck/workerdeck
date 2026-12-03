import type { IncomingMessage, ServerResponse } from 'node:http'
import { WORKTREES_ARCHIVE_ROUTE } from '@workerdeck/protocol'
import type { ServerContext } from '../context.ts'
import { fail, json, readJsonBody, requireMethod } from '../lib/http.ts'
import type { WorktreeService } from '../services/worktrees.ts'

export async function handleWorktrees(
  ctx: ServerContext,
  worktrees: WorktreeService,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://internal')
  if (pathname === ctx.basePath + WORKTREES_ARCHIVE_ROUTE) {
    requireMethod(req, 'GET', 'POST')
    if (req.method === 'GET') {
      json(res, 200, await worktrees.preflight(param(url, 'project'), param(url, 'path')))
      return
    }
    const body = await readJsonBody(req, ctx.maxBodyBytes)
    await worktrees.archive(field(body, 'project'), field(body, 'path'))
    json(res, 200, {})
    return
  }
  requireMethod(req, 'GET')
  json(res, 200, await worktrees.inventory(param(url, 'project')))
}

function param(url: URL, name: string): string {
  return absolute(url.searchParams.get(name), name)
}

function field(body: Record<string, unknown>, name: string): string {
  return absolute(typeof body[name] === 'string' ? body[name] : null, name)
}

function absolute(value: string | null, name: string): string {
  if (!value || !value.startsWith('/') || value.includes('\0')) {
    fail(400, `${name} must be an absolute path`)
  }
  return value
}
