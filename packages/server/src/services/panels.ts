import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { PanelDirectory, PanelRequest } from '@workerdeck/core'
import { errorMessage, parsePanelManifest, PROJECT_PANELS_DIR, type SessionInfo } from '@workerdeck/protocol'
import { LifecycleLocks } from './lifecycle-locks.ts'
import { checkoutOf } from './git-worktree.ts'
import { checkPart, directory, planFiles, regular } from '../lib/file-set.ts'

type PanelSession = Pick<SessionInfo, 'cwd' | 'scope' | 'permissionMode'>
type Save = Extract<PanelRequest, { kind: 'save' }>
type Report = { dir: string; at: number; errors: string[] }
const LOCAL = 'Panels appear only in VS Code on this same machine.'
const MAX_METADATA = 64 * 1024

export class PanelService implements PanelDirectory {
  readonly #writes = new LifecycleLocks()

  constructor(
    private session: (id: string) => PanelSession | undefined,
    private stateDir?: string,
  ) {}

  async perform(from: string, request: PanelRequest): Promise<string> {
    const info = this.session(from)
    if (!info || info.scope !== undefined) {
      throw new Error('Panels require an unscoped agent.')
    }
    const roots = panelRoots(info.cwd, this.stateDir)
    const reports = this.stateDir && join(this.stateDir, 'panel-reports')
    if (request.kind === 'list') {
      const rows = []
      for (const [scope, root] of Object.entries(roots)) {
        try {
          if (!root || !directory(root)) {
            continue
          }
          for (const item of readdirSync(root, { withFileTypes: true })) {
            if (!item.isDirectory()) {
              continue
            }
            const dir = join(root, item.name)
            const report = readReport(reportPath(reports, dir), dir)
            try {
              const manifest = parsePanelManifest(readMetadata(join(dir, 'panel.json')), item.name)
              rows.push({ scope, dir, title: manifest.title, report })
            } catch (error) {
              rows.push({ scope, dir, manifestError: errorMessage(error), report })
            }
          }
        } catch (error) {
          rows.push({ scope, error: errorMessage(error) })
        }
      }
      return LOCAL + '\n' + JSON.stringify(rows)
    }
    const root = roots[request.scope]
    if (!root) {
      throw new Error('Personal panels require a gateway state directory.')
    }
    checkPart(request.name)
    const dir = join(root, request.name)
    return this.#writes.run([dir.toLowerCase()], () => this.#write(from, request, dir, reports))
  }

  async #write(from: string, request: Exclude<PanelRequest, { kind: 'list' }>, dir: string, reports?: string): Promise<string> {
    const info = this.session(from)
    if (!info || info.scope !== undefined) {
      throw new Error('Panels require an unscoped agent.')
    }
    if (info.permissionMode === 'plan') {
      throw new Error('Panel writes are disabled in plan mode.')
    }
    directory(dirname(dir))
    const exists = directory(dir)
    if (reports) {
      directory(reports)
    }
    const previous = exists ? reportPath(reports, dir) : undefined
    if (previous) {
      regular(previous)
    }
    if (request.kind === 'remove') {
      if (!exists) {
        throw new Error('Panel folder does not exist.')
      }
      rmSync(dir, { recursive: true })
      if (previous) {
        rmSync(previous, { force: true })
      }
      return 'Removed ' + dir + '. ' + LOCAL
    }
    const { files, page } = prepare(dir, request)
    if (previous) {
      rmSync(previous, { force: true })
    }
    for (const [file, text] of files) {
      mkdirSync(dirname(file), { recursive: true })
      const temp = join(dirname(file), randomUUID() + '.tmp')
      writeFileSync(temp, text, { flag: 'wx' })
      try {
        renameSync(temp, file)
      } finally {
        rmSync(temp, { force: true })
      }
    }
    const written = Date.now()
    if (!regular(page)) {
      throw new Error('Missing panel entry ' + page)
    }
    const folder = realpathSync(dir)
    const path = reportPath(reports, folder)
    const saved = 'Saved ' + folder + '. ' + LOCAL + ' Runtime errors can arrive later. Check panel_list for the latest report.'
    if (!path) {
      return saved + ' Reports require a gateway state directory.'
    }
    const until = written + 3000
    do {
      await delay(100)
      const report = readReport(path, folder)
      if (report && report.at >= written) {
        return saved + '\n' + JSON.stringify(report)
      }
    } while (Date.now() < until)
    return saved + ' No VS Code window has reported loading it yet.'
  }
}

export function panelRoots(cwd: string, stateDir?: string): { project: string; personal?: string } {
  return { project: join(checkoutOf(cwd), PROJECT_PANELS_DIR), personal: stateDir && join(stateDir, 'panels') }
}

function prepare(dir: string, request: Save) {
  const files = planFiles(dir, request.files, ['panel.json'])
  const path = join(dir, 'panel.json')
  if (!regular(path) && !request.manifest) {
    throw new Error('A new panel requires a manifest.')
  }
  const json = request.manifest ? JSON.stringify(request.manifest, null, 2) + '\n' : readMetadata(path)
  if (Buffer.byteLength(json) > MAX_METADATA) {
    throw new Error('Panel manifest exceeds 64 KiB.')
  }
  const { entry } = parsePanelManifest(json, request.name)
  checkPart(entry)
  if (!/\.(html|tsx?|jsx?)$/i.test(entry)) {
    throw new Error('Expected an HTML or script entry.')
  }
  const page = join(dir, entry)
  if (!files.has(page) && !regular(page)) {
    throw new Error('Missing panel entry ' + entry)
  }
  if (request.manifest) {
    files.set(path, json)
  }
  if (!files.size) {
    throw new Error('Supply manifest or files.')
  }
  return { files, page }
}

function readMetadata(path: string): string {
  const stat = regular(path)
  if (!stat || stat.size > MAX_METADATA) {
    throw new Error('Missing or oversized ' + path)
  }
  return readFileSync(path, 'utf8')
}

function reportPath(root: string | undefined, dir: string): string | undefined {
  return root ? join(root, createHash('sha256').update(realpathSync(dir)).digest('hex').slice(0, 16) + '.json') : undefined
}

function readReport(path: string | undefined, dir: string): Report | undefined {
  if (!path) {
    return
  }
  try {
    if (!directory(dirname(path))) {
      return
    }
    const { dir: folder, at, errors } = JSON.parse(readMetadata(path)) as Report
    if (
      folder === realpathSync(dir) &&
      typeof at === 'number' &&
      Array.isArray(errors) &&
      errors.every((item) => typeof item === 'string')
    ) {
      return { dir: folder, at, errors }
    }
  } catch {
    return
  }
}
