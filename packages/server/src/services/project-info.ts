import { createHash } from 'node:crypto'
import { lstatSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  isProjectGlyph,
  PROJECT_NAME_MAX,
  type ProjectIcon,
  type ProjectIdentity,
  type ProjectInfo,
  type SessionInfo,
  type SessionWorktree,
} from '@workerdeck/protocol'
import { fail } from '../lib/http.ts'
import { hasDotGit, readWorktree } from './git-worktree.ts'
import { contained, readContained } from './host-files.ts'

export const PROJECT_FILE = '.workerdeck.json'
const MAX_PROJECT_FILE_BYTES = 64 * 1024
export const MAX_PROJECT_ICON_BYTES = 512 * 1024
const SHORTCODE_RE = /^[A-Z0-9]{2,5}$/

const DEFAULT_TTL_MS = 30_000
const SWEEP_ABOVE = 256

type IconMediaType = 'image/png' | 'image/svg+xml'

export type ResolvedProjectIcon = { path: string; mediaType: IconMediaType; hash: string }

type Resolution = {
  project?: ProjectInfo
  icon?: ResolvedProjectIcon
  worktree?: SessionWorktree
  expiresAt: number
}

type Discovery = Omit<Resolution, 'expiresAt'> & { unnamed?: boolean }

export class ProjectInfoService {
  readonly #ttlMs: number
  readonly #decorate: (info: SessionInfo) => SessionInfo
  readonly #byCwd = new Map<string, Resolution>()

  // `decorate` runs after the project lookup on every info this service hands out: `withProject` is the one funnel
  // every SessionInfo leaves the server through, so the shell list rides it rather than a second call at every site.
  constructor(options: { ttlMs?: number; decorate?: (info: SessionInfo) => SessionInfo } = {}) {
    this.#ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
    this.#decorate = options.decorate ?? ((info) => info)
  }

  withProject(info: SessionInfo): SessionInfo {
    if (!info.cwd) {
      return this.#decorate(info)
    }
    return this.#decorate(withResolution(info, this.#resolve(info.cwd)))
  }

  // The project lookup alone, for a past conversation: no decoration from the live session (agent, shells, owner).
  withProjectOnly(info: SessionInfo): SessionInfo {
    return info.cwd ? withResolution(info, this.#resolve(info.cwd)) : info
  }

  rootFor(cwd: string): string | undefined {
    return this.#resolve(cwd).project?.root
  }

  iconFor(cwd: string): ResolvedProjectIcon | undefined {
    if (!cwd) {
      return undefined
    }
    return this.#resolve(cwd).icon
  }

  inLinkedWorktree(dir: string): boolean {
    const { worktree } = this.#resolve(dir)
    return worktree !== undefined && !worktree.primary
  }

  identity(dir: string): ProjectIdentity {
    const { project } = this.#resolve(dir)
    return { dir, marker: hasMarker(dir), ...(project ? { project } : {}) }
  }

  // `dir` is the canonical path the caller already checked against the roots.
  writeIdentity(dir: string, fields: { name?: string; glyph?: string }): ProjectIdentity {
    if (!isDirectory(dir)) {
      fail(400, 'dir must be an existing directory')
    }
    const content = { ...(fields.name ? { name: fields.name } : {}), ...(fields.glyph ? { icon: fields.glyph } : {}) }
    try {
      writeFileSync(join(dir, PROJECT_FILE), JSON.stringify(content, null, 2) + '\n', { flag: 'wx', mode: 0o644 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        fail(409, 'the folder already has a project file')
      }
      throw error
    }
    this.#byCwd.clear()
    return this.identity(dir)
  }

  #resolve(cwd: string): Resolution {
    const now = Date.now()
    const held = this.#byCwd.get(cwd)
    if (held && held.expiresAt > now) {
      return held
    }
    if (this.#byCwd.size > SWEEP_ABOVE) {
      for (const [key, entry] of this.#byCwd) {
        if (entry.expiresAt <= now) {
          this.#byCwd.delete(key)
        }
      }
    }
    const fresh = { ...discover(cwd), expiresAt: now + this.#ttlMs }
    this.#byCwd.set(cwd, fresh)
    return fresh
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function hasMarker(dir: string): boolean {
  try {
    lstatSync(join(dir, PROJECT_FILE))
    return true
  } catch {
    return false
  }
}

function withResolution(info: SessionInfo, resolution: Resolution): SessionInfo {
  const { project, worktree } = resolution
  return project || worktree ? { ...info, ...(project ? { project } : {}), ...(worktree ? { worktree } : {}) } : info
}

function discover(cwd: string): Discovery {
  if (!isAbsolute(cwd) || cwd.includes('\0')) {
    return {}
  }
  let dir: string
  try {
    dir = realpathSync(cwd)
  } catch {
    return {}
  }
  const start = dir
  let found: Discovery | undefined
  let markerDir: string | undefined
  let gitTop: string | undefined
  let markerGitTop: string | undefined
  for (;;) {
    if (!found) {
      found = tryLoad(join(dir, PROJECT_FILE), dir)
      markerDir = found ? dir : undefined
    }
    if ((gitTop === undefined || (found && markerGitTop === undefined)) && hasDotGit(dir)) {
      gitTop ??= dir
      markerGitTop = found ? dir : undefined
    }
    const parent = dirname(dir)
    if ((found && markerGitTop !== undefined) || parent === dir) {
      break
    }
    dir = parent
  }
  const worktree = gitTop === undefined ? undefined : readWorktree(gitTop)
  if (worktree && !worktree.primary && (markerDir === undefined || !contained(worktree.root, markerDir))) {
    const fromMain = markerInMain(start, worktree)
    if (fromMain) {
      const { unnamed: _unnamed, ...main } = fromMain
      return { ...main, worktree }
    }
  }
  const markerWorktree = markerGitTop === gitTop ? worktree : markerGitTop === undefined ? undefined : readWorktree(markerGitTop)
  const { unnamed, ...discovered } = found ?? {}
  const project =
    discovered.project && markerWorktree ? mapToMain(discovered.project, markerDir!, markerWorktree, unnamed) : discovered.project
  return { ...discovered, ...(project ? { project } : {}), ...(worktree ? { worktree } : {}) }
}

// A linked worktree with no marker of its own (a gateway-written `.workerdeck.json` is uncommitted in the main) reads
// the main's marker at the same relative path, nearest first. A cwd inside a nested clone or submodule sees that inner
// repository as its worktree and gets no fallback.
function markerInMain(start: string, worktree: SessionWorktree): Discovery | undefined {
  for (let rel = relative(worktree.root, start); ; rel = dirname(rel)) {
    const dir = rel === '.' ? worktree.main : join(worktree.main, rel)
    const found = tryLoad(join(dir, PROJECT_FILE), dir)
    if (found || rel === '.' || rel === '') {
      return found
    }
  }
}

function mapToMain(project: ProjectInfo, markerDir: string, worktree: SessionWorktree, unnamed: boolean | undefined): ProjectInfo {
  if (worktree.primary) {
    return project
  }
  const root = join(worktree.main, relative(worktree.root, markerDir))
  return { ...project, root, ...(unnamed ? { name: basename(root) } : {}) }
}

function tryLoad(file: string, root: string): Discovery | undefined {
  let stat
  try {
    stat = lstatSync(file)
  } catch {
    return undefined
  }
  // A symlinked project file is skipped, not followed - the agent writes this tree.
  if (!stat.isFile() || stat.size > MAX_PROJECT_FILE_BYTES) {
    return undefined
  }
  const read = readContained(file)
  if (!read.ok) {
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(read.data.toString('utf8'))
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return undefined
  }
  const raw = parsed as { name?: unknown; icon?: unknown; shortcode?: unknown }
  const declared = typeof raw.name === 'string' ? raw.name.trim().slice(0, PROJECT_NAME_MAX) : ''
  const name = declared || basename(root)
  const icon = classifyIcon(raw.icon, root)
  const shortcode = classifyShortcode(raw.shortcode)
  const project: ProjectInfo = { name, root, ...(icon ? { icon: icon.wire } : {}), ...(shortcode ? { shortcode } : {}) }
  return {
    project,
    ...(declared ? {} : { unnamed: true }),
    ...(icon?.resolved ? { icon: icon.resolved } : {}),
  }
}

function classifyShortcode(value: unknown): string | undefined {
  return typeof value === 'string' && SHORTCODE_RE.test(value) ? value : undefined
}

function classifyIcon(value: unknown, root: string): { wire: ProjectIcon; resolved?: ResolvedProjectIcon } | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const declared = value.trim()
  if (!declared || declared.includes('\0') || declared.length > 512) {
    return undefined
  }
  const lower = declared.toLowerCase()
  const mediaType: IconMediaType | undefined = lower.endsWith('.png') ? 'image/png' : lower.endsWith('.svg') ? 'image/svg+xml' : undefined
  if (!mediaType) {
    if (!isProjectGlyph(declared)) {
      return undefined
    }
    return { wire: { type: 'glyph', name: declared } }
  }
  if (isAbsolute(declared) || declared.includes('\\')) {
    return undefined
  }
  let canonical: string
  try {
    canonical = realpathSync(resolve(root, declared))
  } catch {
    return undefined
  }
  if (!contained(root, canonical)) {
    return undefined
  }
  let stat
  try {
    stat = lstatSync(canonical)
  } catch {
    return undefined
  }
  if (!stat.isFile() || stat.size === 0 || stat.size > MAX_PROJECT_ICON_BYTES) {
    return undefined
  }
  const read = readContained(canonical)
  if (!read.ok || read.data.length > MAX_PROJECT_ICON_BYTES) {
    return undefined
  }
  const hash = createHash('sha256').update(read.data).digest('hex')
  return {
    wire: { type: 'image', mediaType, hash },
    resolved: { path: canonical, mediaType, hash },
  }
}
