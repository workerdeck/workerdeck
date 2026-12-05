import { realpathSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { FOLDER_MISSING_CODE, isProjectGlyph, PROJECT_NAME_MAX, projectArchiveKey } from '@workerdeck/protocol'
import type { ServerContext } from '../context.ts'
import { fail, json, readJsonBody, requireMethod } from '../lib/http.ts'
import { sessionCwdAllowed } from '../services/project-info.ts'

// oxlint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const MAX_ROOT_CHARS = 4096

export async function handleProjectIdentity(ctx: ServerContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
  requireMethod(req, 'GET', 'PUT')
  if (req.method === 'GET') {
    const dir = new URL(req.url ?? '/', 'http://internal').searchParams.get('dir')
    allowedDir(ctx, dir)
    json(res, 200, ctx.projects.identity(dir!))
    return
  }
  const body = await readJsonBody(req, ctx.maxBodyBytes)
  const dir = allowedDir(ctx, typeof body.dir === 'string' ? body.dir : null)
  const name = optionalString(body.name, 'name')?.trim() || undefined
  const glyph = optionalString(body.glyph, 'glyph') || undefined
  if (name !== undefined && (name.length > PROJECT_NAME_MAX || CONTROL_RE.test(name))) {
    fail(400, `name must be at most ${PROJECT_NAME_MAX} printable characters`)
  }
  if (glyph !== undefined && !isProjectGlyph(glyph)) {
    fail(400, 'glyph must be a lucide icon name')
  }
  json(res, 201, ctx.projects.writeIdentity(dir, { name, glyph }))
}

// No roots check and no folder check: the key only marks a list heading, and a deleted project must still restore.
export async function handleProjectArchive(ctx: ServerContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
  requireMethod(req, 'PUT')
  const body = await readJsonBody(req, ctx.maxBodyBytes)
  if (typeof body.root !== 'string' || !body.root.startsWith('/') || body.root.length > MAX_ROOT_CHARS || CONTROL_RE.test(body.root)) {
    fail(400, 'root must be an absolute path')
  }
  if (typeof body.archived !== 'boolean') {
    fail(400, 'archived must be a boolean')
  }
  const root = projectArchiveKey({ cwd: body.root })
  ctx.projectArchive.set(root, body.archived)
  json(res, 200, { root, archived: body.archived })
}

// Answers the canonical path the roots check used: `PUT` writes there, `GET` echoes the caller's own `dir`.
function allowedDir(ctx: ServerContext, value: string | null): string {
  if (!value || !value.startsWith('/') || value.includes('\0')) {
    fail(400, 'dir must be an absolute path')
  }
  let real: string
  try {
    real = realpathSync(value)
  } catch {
    fail(404, 'the folder does not exist', FOLDER_MISSING_CODE)
  }
  if (!sessionCwdAllowed(real, ctx.options.allowedCwdRoots)) {
    fail(403, 'dir is outside the allowed roots')
  }
  return real
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined
  }
  if (typeof value !== 'string') {
    fail(400, `${field} must be a string`)
  }
  return value
}
