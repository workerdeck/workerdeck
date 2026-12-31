import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import type { WidgetDirectory, WidgetRequest } from '@workerdeck/core'
import {
  widgetMarkText,
  type SessionInfo,
  type WidgetInfo,
  type WidgetPatch,
  type WidgetReport,
  type WidgetSummary,
} from '@workerdeck/protocol'
import { isMissing, writeFileAtomicSync, writeJsonAtomicSync } from '../lib/atomic-file.ts'
import { checkPart, directory, planFiles, regular } from '../lib/file-set.ts'
import { hashBytes } from '../lib/http.ts'
import { checkoutOf } from './git-worktree.ts'
import { createHostFileRoots, readContained, resolveExisting, type HostFileRoots } from './host-files.ts'
import { LifecycleLocks } from './lifecycle-locks.ts'
import { panelRoots } from './panels.ts'

type WidgetSession = Pick<SessionInfo, 'cwd' | 'scope'>

// `panel` is the real path of the custom panel this widget is a piece of; the state is then that panel's own.
// `stateSince` is the version from which on the state has lived where it does now.
type Stored = Omit<WidgetInfo, 'state'> & { panel?: string; createdAt: number; stateSince: number }

export type WidgetServiceOptions = {
  dir: string
  stateDir?: string
  roots: () => HostFileRoots | null
  reportWaitMs?: number
  maxSessionBytes?: number
}

const ID = /^w-[0-9a-f]{12}$/
const ENTRIES = ['index.tsx', 'index.jsx', 'index.ts', 'index.js', 'index.html']
const LIMITS = { files: 300, bytes: 32 * 1024 * 1024 }
const MAX_PROPS_BYTES = 256 * 1024
const MAX_STATE_BYTES = 4 * 1024 * 1024
const TRIM_AFTER_BYTES = 4 * 1024 * 1024
const MAX_SESSION_BYTES = 256 * 1024 * 1024
const REPORT_WAIT_MS = 3000
const MAX_ERRORS = 10
const MAX_ERROR_CHARS = 1500
const SKIPPED = new Set(['node_modules'])

export class WidgetService implements WidgetDirectory {
  readonly #session: (id: string) => WidgetSession | undefined
  readonly #options: WidgetServiceOptions
  readonly #writes = new LifecycleLocks()
  readonly #reports = new Map<string, WidgetReport>()
  // Bytes of state written per session since its widgets were last weighed, which is too slow for every save.
  readonly #saved = new Map<string, number>()
  readonly #waiting = new Map<string, () => void>()

  constructor(session: (id: string) => WidgetSession | undefined, options: WidgetServiceOptions) {
    this.#session = session
    this.#options = options
  }

  async show(from: string, request: WidgetRequest): Promise<string> {
    const info = this.#session(from)
    if (!info || info.scope !== undefined) {
      throw new Error('Widgets require an unscoped agent.')
    }
    const id = request.id ?? `w-${randomBytes(6).toString('hex')}`
    const widget = await this.#writes.run([id], async () => this.#write(from, id, info, request))
    const key = reportKey(from, id)
    const before = request.id === undefined ? undefined : this.#reports.get(key)
    const report = await this.#reported(key, widget.version)
    return [
      `${widgetMarkText(widget)} "${widget.title}" is in the chat. To change it, call widget_show with id "${id}".`,
      ...(before?.version === widget.version - 1 && before.errors.length > 0
        ? [`Version ${before.version} had failed with:`, ...before.errors]
        : []),
      report === undefined
        ? 'No VS Code window has answered yet. It is drawn once one shows this chat.'
        : report.built
          ? 'It compiled without errors and is drawn once its row is in view; nothing needs fixing.'
          : report.errors.length > 0
            ? `It failed with:\n${report.errors.join('\n')}`
            : 'It was drawn without errors.',
    ].join('\n')
  }

  list(session: string): WidgetSummary[] {
    return this.#stored(session)
      .sort((a, b) => b.at - a.at)
      .map(({ widget: { id, version, title, createdAt, height } }) => ({ id, version, title, createdAt, height }))
  }

  read(session: string, id: string): WidgetInfo | undefined {
    const stored = this.#read(session, id)
    if (!stored) {
      return undefined
    }
    const { panel: _panel, createdAt: _createdAt, stateSince: _stateSince, ...widget } = stored
    return { ...widget, state: readState(this.#stateDir(session, stored)) }
  }

  files(session: string, { id, version }: Pick<WidgetInfo, 'id' | 'version'>): Record<string, string> {
    const files = readTree(this.#files(session, id, version))
    return Object.fromEntries(Object.entries(files).map(([name, data]) => [name, data.toString('base64')]))
  }

  patch(session: string, id: string, patch: WidgetPatch): Promise<boolean> {
    return this.#writes.run([id], async () => {
      const stored = this.#read(session, id)
      if (!stored) {
        return false
      }
      if (patch.report) {
        this.#report(reportKey(session, id), patch.report)
      }
      if (patch.state && patch.state.version >= stored.stateSince) {
        const text = `${JSON.stringify(patch.state.value ?? null, null, 2)}\n`
        if (Buffer.byteLength(text) > MAX_STATE_BYTES) {
          throw new Error('The state of a widget is limited to 4 MiB.')
        }
        const dir = this.#stateDir(session, stored)
        if (!dir) {
          throw new Error('The panel of this widget is gone.')
        }
        writeFileAtomicSync(join(dir, 'state.json'), text)
        const saved = (this.#saved.get(session) ?? 0) + Buffer.byteLength(text)
        this.#saved.set(session, saved)
        if (saved > TRIM_AFTER_BYTES) {
          this.#trim(session, id)
        }
      }
      if (patch.height !== undefined && patch.height !== stored.height) {
        writeJsonAtomicSync(this.#manifest(session, id), { ...stored, height: patch.height })
      }
      return true
    })
  }

  drop(session: string): void {
    this.#saved.delete(session)
    rmSync(this.#sessionDir(session), { recursive: true, force: true })
    for (const key of this.#reports.keys()) {
      if (key.startsWith(`${session}\n`)) {
        this.#reports.delete(key)
      }
    }
  }

  #write(session: string, id: string, info: WidgetSession, request: WidgetRequest): Stored {
    const before = request.id === undefined ? undefined : this.#read(session, id)
    if (request.id !== undefined && !before) {
      throw new Error(`There is no widget ${JSON.stringify(request.id)} in this chat.`)
    }
    const version = (before?.version ?? 0) + 1
    const panel = request.panel ? this.#panel(info.cwd, request.panel) : request.dir === undefined ? before?.panel : undefined
    const content = {
      ...this.#base(session, info.cwd, request, before),
      ...asBuffers(request.files),
      ...this.#assets(info.cwd, request.assets),
    }
    const target = this.#files(session, id, version)
    planFiles(target, request.files)
    const named = Object.keys({ ...request.files, ...request.assets })
    const hidden = named.find((name) => name.split('/').some((part) => part.startsWith('.') || SKIPPED.has(part)))
    if (hidden !== undefined) {
      throw new Error(`Invalid path ${JSON.stringify(hidden)}: files in dot folders or node_modules are left out of a widget.`)
    }
    planFiles(target, Object.fromEntries(named.map((name) => [name, content[name]!])), [], LIMITS)
    checkSize(content)
    const entry = request.entry ?? (before && content[before.entry] ? before.entry : ENTRIES.find((name) => content[name]))
    if (entry === undefined || !content[entry]) {
      throw new Error(entry === undefined ? `Name the entry, or call it one of ${ENTRIES.join(', ')}.` : `Missing widget entry ${entry}`)
    }
    if (!/\.(html|tsx?|jsx?)$/i.test(entry)) {
      throw new Error('Expected an HTML or script entry.')
    }
    const props = request.props ?? before?.props
    if (props && Buffer.byteLength(JSON.stringify(props)) > MAX_PROPS_BYTES) {
      throw new Error('The props of a widget are limited to 256 KiB. Put larger data in a .json file and import it.')
    }
    rmSync(target, { recursive: true, force: true })
    for (const [name, data] of Object.entries(content)) {
      const file = join(target, name)
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      writeFileSync(file, data, { mode: 0o600 })
    }
    const stored: Stored = {
      id,
      version,
      title: request.title,
      entry,
      props,
      height: request.height ?? before?.height,
      panel,
      createdAt: before?.createdAt ?? Date.now(),
      stateSince: before && before.panel === panel ? before.stateSince : version,
    }
    writeJsonAtomicSync(this.#manifest(session, id), stored)
    if (before) {
      rmSync(this.#files(session, id, before.version), { recursive: true, force: true })
    }
    this.#trim(session, id)
    return stored
  }

  #base(session: string, cwd: string, request: WidgetRequest, before: Stored | undefined): Record<string, Buffer> {
    if (request.dir !== undefined && request.panel) {
      throw new Error('Pass either dir or panel.')
    }
    if (request.dir !== undefined) {
      return readTree(this.#host(cwd, request.dir, 'dir'))
    }
    if (request.panel) {
      if (request.entry === undefined) {
        throw new Error('A piece of a panel needs an entry: the file in the panel that draws it.')
      }
      const files = readTree(this.#panel(cwd, request.panel))
      delete files['state.json']
      return files
    }
    return before ? readTree(this.#files(session, before.id, before.version)) : {}
  }

  #panel(cwd: string, { name, scope }: NonNullable<WidgetRequest['panel']>): string {
    checkPart(name)
    const root = panelRoots(cwd, this.#options.stateDir)[scope]
    const dir = root && join(root, name)
    if (!dir || !directory(root) || !directory(dir) || !existsSync(join(dir, 'panel.json'))) {
      throw new Error(`There is no ${scope} panel "${name}".`)
    }
    return realpathSync(dir)
  }

  #assets(cwd: string, assets: WidgetRequest['assets'] = {}): Record<string, Buffer> {
    const named = Object.entries(assets)
    if (named.length > LIMITS.files) {
      throw new Error(`A widget has at most ${LIMITS.files} files.`)
    }
    let bytes = 0
    const found = named.map(([name, path]) => {
      const file = this.#host(cwd, path, 'file')
      bytes += statSync(file).size
      if (bytes > LIMITS.bytes) {
        throw new Error(`A widget is limited to ${LIMITS.bytes / 1024 / 1024} MiB.`)
      }
      return { name, path, file }
    })
    return Object.fromEntries(
      found.map(({ name, path, file }) => {
        const read = readContained(file)
        if (!read.ok) {
          throw new Error(`Could not read ${path}`)
        }
        return [name, read.data]
      }),
    )
  }

  // Checked on every access: a panel folder replaced by a link since would lead a save elsewhere.
  #stateDir(session: string, { id, panel }: Stored): string | undefined {
    if (panel === undefined) {
      return this.#dir(session, id)
    }
    try {
      return realpathSync(panel) === panel ? panel : undefined
    } catch {
      return undefined
    }
  }

  // What an agent names is copied only from where the clients may read too: the project, a temp folder, the file roots.
  #host(cwd: string, path: string, kind: 'file' | 'dir'): string {
    const near = [checkoutOf(cwd), '/tmp', tmpdir()].filter((dir) => existsSync(dir))
    const configured = this.#options.roots()
    const roots = { ...configured, roots: [...createHostFileRoots(near).roots, ...(configured?.roots ?? [])] }
    const found = resolveExisting(roots, path)
    if (!found.ok || found.kind !== kind) {
      throw new Error(`There is no ${kind === 'dir' ? 'folder' : 'file'} ${JSON.stringify(path)} in the project or a temp folder.`)
    }
    return found.path
  }

  #report(key: string, report: WidgetReport): void {
    const last = this.#reports.get(key)
    if (last && (report.version < last.version || (report.version === last.version && report.built && !last.built))) {
      return
    }
    const errors = report.errors.slice(0, MAX_ERRORS).map((error) => error.slice(0, MAX_ERROR_CHARS))
    this.#reports.set(key, { ...report, errors })
    if (!report.built) {
      this.#waiting.get(`${key} ${report.version}`)?.()
    }
  }

  async #reported(key: string, version: number): Promise<WidgetReport | undefined> {
    const waited = `${key} ${version}`
    const known = this.#reports.get(key)
    if (known?.version !== version || known.built) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.#options.reportWaitMs ?? REPORT_WAIT_MS)
        this.#waiting.set(waited, () => {
          clearTimeout(timer)
          resolve()
        })
      })
      this.#waiting.delete(waited)
    }
    const report = this.#reports.get(key)
    return report?.version === version ? report : undefined
  }

  #read(session: string, id: string): Stored | undefined {
    if (!ID.test(id)) {
      return undefined
    }
    try {
      return JSON.parse(readFileSync(this.#manifest(session, id), 'utf8')) as Stored
    } catch (error) {
      if (isMissing(error)) {
        return undefined
      }
      throw error
    }
  }

  #stored(session: string): { widget: Stored; at: number }[] {
    const root = this.#sessionDir(session)
    const names = existsSync(root) ? readdirSync(root) : []
    return names.flatMap((name) => {
      const widget = this.#read(session, name)
      return widget ? [{ widget, at: statSync(this.#files(session, name, widget.version)).mtimeMs }] : []
    })
  }

  #trim(session: string, keep: string): void {
    this.#saved.delete(session)
    let held = 0
    const newest = this.#stored(session).sort((a, b) => Number(b.widget.id === keep) - Number(a.widget.id === keep) || b.at - a.at)
    for (const { widget } of newest) {
      held += diskBytes(this.#dir(session, widget.id))
      if (held > (this.#options.maxSessionBytes ?? MAX_SESSION_BYTES) && widget.id !== keep) {
        rmSync(this.#dir(session, widget.id), { recursive: true, force: true })
      }
    }
  }

  #sessionDir(session: string): string {
    return join(this.#options.dir, hashBytes(Buffer.from(session)))
  }

  #dir(session: string, id: string): string {
    return join(this.#sessionDir(session), id)
  }

  #manifest(session: string, id: string): string {
    return join(this.#dir(session, id), 'widget.json')
  }

  #files(session: string, id: string, version: number): string {
    return join(this.#dir(session, id), `v${version}`)
  }
}

function reportKey(session: string, id: string): string {
  return `${session}\n${id}`
}

function readState(dir: string | undefined): unknown {
  if (dir === undefined) {
    return undefined
  }
  const path = join(dir, 'state.json')
  try {
    // Windows cannot open a file without following a link, so the link is refused before.
    regular(path)
    const read = readContained(path)
    return read.ok ? (JSON.parse(read.data.toString('utf8')) as unknown) : undefined
  } catch {
    return undefined
  }
}

function asBuffers(files: Record<string, string> = {}): Record<string, Buffer> {
  return Object.fromEntries(Object.entries(files).map(([name, text]) => [name, Buffer.from(text)]))
}

function checkSize(content: Record<string, Buffer>): void {
  const files = Object.values(content)
  if (files.length > LIMITS.files) {
    throw new Error(`A widget has at most ${LIMITS.files} files.`)
  }
  if (files.reduce((sum, data) => sum + data.length, 0) > LIMITS.bytes) {
    throw new Error(`A widget is limited to ${LIMITS.bytes / 1024 / 1024} MiB.`)
  }
}

// Plain files only: a link in the folder could lead anywhere.
function walk(dir: string): string[] {
  const found: string[] = []
  const pending = [dir]
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || SKIPPED.has(entry.name)) {
        continue
      }
      if (entry.isDirectory()) {
        pending.push(join(at, entry.name))
      } else if (entry.isFile()) {
        found.push(join(at, entry.name))
      }
      if (found.length > LIMITS.files) {
        throw new Error(`A widget has at most ${LIMITS.files} files.`)
      }
    }
  }
  return found
}

function diskBytes(dir: string): number {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .reduce((sum, entry) => sum + statSync(join(entry.parentPath, entry.name)).size, 0)
}

function treeBytes(dir: string): number {
  return walk(dir).reduce((sum, path) => sum + statSync(path).size, 0)
}

function readTree(dir: string): Record<string, Buffer> {
  if (treeBytes(dir) > LIMITS.bytes) {
    throw new Error(`A widget is limited to ${LIMITS.bytes / 1024 / 1024} MiB.`)
  }
  return Object.fromEntries(
    walk(dir)
      .sort()
      .flatMap((path) => {
        const read = readContained(path)
        return read.ok ? [[relative(dir, path).split(sep).join('/'), read.data]] : []
      }),
  )
}
