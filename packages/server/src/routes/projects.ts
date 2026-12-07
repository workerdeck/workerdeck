import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { FOLDER_MISSING_CODE, isProjectGlyph, PROJECT_NAME_MAX, projectArchiveKey } from '@workerdeck/protocol'
import type { CreateProjectResponse, ProjectEntry } from '@workerdeck/protocol'
import type { ServerContext } from '../context.ts'
import { absolutePath, CONTROL_RE, fail, json, readJsonBody, requireMethod } from '../lib/http.ts'
import { sessionCwdAllowed } from '../services/cwd-roots.ts'
import { PROJECT_FILE } from '../services/project-info.ts'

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
  const dir = allowedDir(ctx, body.dir)
  json(res, 201, ctx.projects.writeIdentity(dir, identityFields(body)))
}

// `POST` registers the project `dir` resolves to (200), writing its marker first when there is none (201).
export async function handleProjects(ctx: ServerContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
  requireMethod(req, 'POST', 'DELETE')
  if (req.method === 'DELETE') {
    ctx.projectRegistry.set(requestedRoot(new URL(req.url ?? '/', 'http://internal').searchParams.get('root')), false)
    res.writeHead(204).end()
    return
  }
  const body = await readJsonBody(req, ctx.maxBodyBytes)
  const dir = allowedDir(ctx, body.dir)
  const fields = identityFields(body)
  const identity = ctx.projects.identity(dir)
  if (!identity.project && identity.marker) {
    fail(409, `${join(dir, PROJECT_FILE)} exists but does not read as a project file`)
  }
  if (!identity.project && ctx.projects.inLinkedWorktree(dir)) {
    fail(409, 'create the project in the main worktree; its linked worktrees share it')
  }
  const project = identity.project ?? ctx.projects.writeIdentity(dir, fields).project
  if (!project) {
    fail(500, 'the project file did not resolve to a project')
  }
  const root = projectArchiveKey({ cwd: project.root })
  ctx.projectRegistry.set(root, true)
  const entry = projectEntry(ctx, root)
  if (!entry) {
    fail(500, 'the project file did not resolve to a project')
  }
  json(res, identity.project ? 200 : 201, { project: entry, created: !identity.project } satisfies CreateProjectResponse)
}

// The registered projects a sessions list carries: a root outside today's allowed roots, or one that now resolves to
// another project or to none, draws no heading.
export function registeredProjects(ctx: ServerContext): ProjectEntry[] {
  return ctx.projectRegistry
    .list()
    .filter((root) => sessionCwdAllowed(root, ctx.options.allowedCwdRoots))
    .flatMap((root) => projectEntry(ctx, root) ?? [])
}

function projectEntry(ctx: ServerContext, root: string): ProjectEntry | undefined {
  const archived = ctx.projectArchive.has(root) ? { archived: true as const } : {}
  if (!existsSync(root)) {
    return { root, name: root.slice(root.lastIndexOf('/') + 1) || root, ...archived, missing: true }
  }
  const project = ctx.projects.identity(root).project
  if (!project || projectArchiveKey({ cwd: project.root }) !== root) {
    return undefined
  }
  return {
    root,
    name: project.name,
    ...(project.shortcode ? { shortcode: project.shortcode } : {}),
    ...(project.icon ? { icon: project.icon } : {}),
    ...archived,
  }
}

function identityFields(body: Record<string, unknown>): { name?: string; glyph?: string } {
  const name = optionalString(body.name, 'name')?.trim() || undefined
  const glyph = optionalString(body.glyph, 'glyph') || undefined
  if (name !== undefined && (name.length > PROJECT_NAME_MAX || CONTROL_RE.test(name))) {
    fail(400, `name must be at most ${PROJECT_NAME_MAX} printable characters`)
  }
  if (glyph !== undefined && !isProjectGlyph(glyph)) {
    fail(400, 'glyph must be a lucide icon name')
  }
  return { ...(name ? { name } : {}), ...(glyph ? { glyph } : {}) }
}

function requestedRoot(value: unknown): string {
  const requested = absolutePath(value, 'root')
  if (requested.length > MAX_ROOT_CHARS || CONTROL_RE.test(requested)) {
    fail(400, 'root must be an absolute path')
  }
  return projectArchiveKey({ cwd: requested })
}

// No roots check and no folder check: the key only marks a list heading, and a deleted project must still restore.
export async function handleProjectArchive(ctx: ServerContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
  requireMethod(req, 'PUT')
  const body = await readJsonBody(req, ctx.maxBodyBytes)
  const root = requestedRoot(body.root)
  if (typeof body.archived !== 'boolean') {
    fail(400, 'archived must be a boolean')
  }
  ctx.projectArchive.set(root, body.archived)
  json(res, 200, { root, archived: body.archived })
}

// Answers the canonical path the roots check used: `PUT` writes there, `GET` echoes the caller's own `dir`.
function allowedDir(ctx: ServerContext, value: unknown): string {
  const dir = absolutePath(value, 'dir')
  let real: string
  try {
    real = realpathSync(dir)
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
