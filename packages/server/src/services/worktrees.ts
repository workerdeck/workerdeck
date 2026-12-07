import { basename } from 'node:path'
import {
  agentRef,
  type SessionInfo,
  type WorktreeArchivePreflight,
  type WorktreeArchiveRefusal,
  type WorktreeEntry,
  type WorktreeHome,
  type WorktreeInventory,
  type WorktreeShell,
  type WorktreeStatus,
} from '@workerdeck/protocol'
import type { ServerContext } from '../context.ts'
import { fail } from '../lib/http.ts'
import { type ConfigOverrides, filterOverrides, type GitRunner, runGit } from '../lib/safe-git.ts'
import { realpathOrUndefined } from './git-worktree.ts'
import { contained } from './host-files.ts'
import { type ListedWorktree, parseStatus, parseWorktreeList } from './worktree-parse.ts'

const REMOVE_TIMEOUT_MS = 10 * 60_000
const INVENTORY_TTL_MS = 3_000

type GitView = {
  main: string
  primaryHead?: string
  worktrees: ViewedWorktree[]
}

type ViewedWorktree = ListedWorktree & { overrides?: ConfigOverrides; status?: WorktreeStatus; inPrimary?: boolean }

type Occupant = { cwd: string }

export class WorktreeService {
  readonly #ctx: ServerContext
  readonly #git: GitRunner
  readonly #views = new Map<string, { view: Promise<GitView | undefined>; expiresAt: number }>()

  constructor(ctx: ServerContext, git: GitRunner = runGit) {
    this.#ctx = ctx
    this.#git = git
  }

  async inventory(project: string): Promise<WorktreeInventory> {
    const occupants = await this.#occupants(project)
    const view = await this.#view(occupants.project, false)
    const paths = view.worktrees.map((entry) => entry.path)
    return {
      project: occupants.project,
      main: view.main,
      worktrees: view.worktrees.map((entry) => this.#entry(entry, paths, occupants)),
    }
  }

  async preflight(project: string, path: string): Promise<WorktreeArchivePreflight> {
    const occupants = await this.#occupants(project)
    const view = await this.#view(occupants.project, true)
    const target = findListed(view, path)
    const paths = view.worktrees.map((entry) => entry.path)
    const entry = this.#entry(target, paths, occupants)
    const refusals: WorktreeArchiveRefusal[] = []
    const add = (refusal: WorktreeArchiveRefusal, when: boolean | undefined): void => {
      if (when) {
        refusals.push(refusal)
      }
    }
    add('primary', entry.primary)
    add('prunable', entry.prunable)
    add('locked', entry.locked !== undefined)
    add('unreadable', !entry.prunable && entry.status === undefined)
    add('dirty', entry.status?.dirty)
    add('untracked', entry.status?.untracked)
    add('home', entry.homes.length > 0)
    add('running-shell', entry.shells.length > 0)
    const overrides = target.overrides
    const readable = !entry.primary && overrides !== undefined && entry.status !== undefined
    const [referenced, ignored, unmerged] = readable
      ? await Promise.all([
          this.#referenced(target.path, overrides),
          this.#ignored(target.path, overrides),
          this.#unmerged(target.path, overrides, view.primaryHead),
        ])
      : [undefined, undefined, undefined]
    add('unreferenced-head', readable && referenced === false)
    add('unreadable', readable && (referenced === undefined || ignored === undefined))
    return {
      path: target.path,
      refusals,
      ignored: ignored ?? [],
      ...(target.branch === undefined ? {} : { branch: target.branch }),
      ...(unmerged === undefined ? {} : { unmergedCommits: unmerged }),
    }
  }

  async archive(project: string, path: string): Promise<void> {
    const preflight = await this.preflight(project, path)
    if (preflight.refusals.length > 0) {
      fail(409, `the worktree cannot be archived: ${preflight.refusals.join(', ')}`, undefined, { preflight })
    }
    const key = realpathOrUndefined(project) ?? project
    const view = await this.#view(key, false)
    const target = findListed(view, path)
    const removed = await this.#git(view.main, ['worktree', 'remove', target.listed], {
      timeoutMs: REMOVE_TIMEOUT_MS,
      config: target.overrides ?? [],
    })
    this.#views.delete(key)
    if (!removed.ok) {
      fail(409, firstLine(removed.stderr) ?? 'git worktree remove failed')
    }
  }

  #entry(listed: ViewedWorktree, paths: readonly string[], occupants: Occupants): WorktreeEntry {
    const owns = (cwd: string): boolean => deepestContaining(paths, cwd) === listed.path
    return {
      path: listed.path,
      name: basename(listed.path),
      primary: listed.primary,
      ...(listed.branch === undefined ? {} : { branch: listed.branch }),
      ...(listed.head === undefined ? {} : { head: listed.head }),
      ...(listed.locked ? { locked: listed.locked } : {}),
      ...(listed.prunable ? { prunable: true } : {}),
      ...(listed.status ? { status: listed.status } : {}),
      ...(listed.inPrimary === undefined ? {} : { inPrimary: listed.inPrimary }),
      homes: occupants.homes.filter((home) => owns(home.cwd)).map(({ cwd: _cwd, ...home }) => home),
      shells: occupants.shells.filter((shell) => owns(shell.realCwd)).map(({ realCwd: _real, ...shell }) => shell),
    }
  }

  async #occupants(project: string): Promise<Occupants> {
    const wanted = realpathOrUndefined(project) ?? project
    const ctx = this.#ctx
    const live = ctx.registry.list().map((info) => ctx.projects.withProject(info))
    const records = new Map((await ctx.records.list()).map((record) => [record.id, record]))
    const liveIds = new Set(live.map((info) => info.id))
    const homes: Array<WorktreeHome & Occupant> = []
    let known = false
    for (const info of live) {
      known ||= info.project?.root === wanted
      const cwd = realpathOrUndefined(info.cwd)
      if (cwd) {
        homes.push({ ...liveHome(info), cwd })
      }
    }
    for (const agent of ctx.agents.list()) {
      if (liveIds.has(agent.id)) {
        continue
      }
      const record = records.get(agent.id)
      const last = record?.conversations.at(-1)
      const effective = (record?.running ?? record?.requested)?.cwd || last?.cwd || agent.config.cwd
      const cwd = effective ? realpathOrUndefined(effective) : undefined
      if (!cwd) {
        continue
      }
      known ||= ctx.projects.rootFor(cwd) === wanted
      const title = last?.title
      homes.push({
        state: 'dormant',
        sessionId: agent.id,
        agent: agentRef(agent),
        ...(title ? { title } : {}),
        cwd,
      })
    }
    if (!known) {
      fail(404, 'no session or agent belongs to that project')
    }
    const shells = (ctx.shells?.running() ?? []).flatMap((shell) => {
      const realCwd = realpathOrUndefined(shell.cwd)
      return realCwd ? [{ id: shell.id, sessionId: shell.sessionId, label: shell.label, cwd: shell.cwd, realCwd }] : []
    })
    return { project: wanted, homes, shells }
  }

  async #view(project: string, fresh: boolean): Promise<GitView> {
    const now = Date.now()
    const held = this.#views.get(project)
    if (!fresh && held && held.expiresAt > now) {
      const view = await held.view
      if (view) {
        return view
      }
    }
    const view = this.#readView(project)
    this.#views.set(project, { view, expiresAt: now + INVENTORY_TTL_MS })
    const read = await view
    if (!read) {
      this.#views.delete(project)
      fail(404, 'that project is not in a git repository with a main worktree')
    }
    return read
  }

  async #readView(project: string): Promise<GitView | undefined> {
    const listed = await this.#git(project, ['worktree', 'list', '--porcelain', '-z'])
    if (!listed.ok) {
      return undefined
    }
    const worktrees = parseWorktreeList(listed.stdout)
    const primary = worktrees[0]
    if (!primary || primary.bare || !contained(primary.path, project)) {
      return undefined
    }
    const read = await Promise.all(
      worktrees.map(async (entry): Promise<ViewedWorktree> => {
        if (entry.prunable || entry.bare) {
          return entry
        }
        const overrides = await filterOverrides(this.#git, entry.path)
        if (!overrides) {
          return entry
        }
        const [status, inPrimary] = await Promise.all([this.#status(entry.path, overrides), this.#inPrimary(entry, primary, overrides)])
        return { ...entry, overrides, ...(status ? { status } : {}), ...(inPrimary === undefined ? {} : { inPrimary }) }
      }),
    )
    return { main: primary.path, ...(primary.head ? { primaryHead: primary.head } : {}), worktrees: read.filter((entry) => !entry.bare) }
  }

  async #status(path: string, config: ConfigOverrides): Promise<WorktreeStatus | undefined> {
    const result = await this.#git(path, ['status', '--porcelain=v2', '--branch', '--ignore-submodules=all', '-z'], { config })
    return result.ok ? parseStatus(result.stdout) : undefined
  }

  async #inPrimary(entry: ListedWorktree, primary: ListedWorktree, config: ConfigOverrides): Promise<boolean | undefined> {
    if (entry.primary) {
      return entry.head === undefined ? undefined : true
    }
    if (entry.head === undefined || primary.head === undefined) {
      return undefined
    }
    const result = await this.#git(entry.path, ['merge-base', '--is-ancestor', entry.head, primary.head], { config })
    return result.code === 0 ? true : result.code === 1 ? false : undefined
  }

  async #referenced(path: string, config: ConfigOverrides): Promise<boolean | undefined> {
    const result = await this.#git(path, ['for-each-ref', '--count=1', '--contains', 'HEAD', '--format=%(refname)'], { config })
    return result.ok ? result.stdout.trim() !== '' : undefined
  }

  async #ignored(path: string, config: ConfigOverrides): Promise<string[] | undefined> {
    const result = await this.#git(path, ['status', '--porcelain=v1', '--ignored', '--ignore-submodules=all', '-z'], { config })
    if (!result.ok) {
      return undefined
    }
    return result.stdout
      .split('\0')
      .filter((line) => line.startsWith('!! '))
      .map((line) => line.slice(3))
  }

  async #unmerged(path: string, config: ConfigOverrides, primaryHead: string | undefined): Promise<number | undefined> {
    if (primaryHead === undefined) {
      return undefined
    }
    const result = await this.#git(path, ['rev-list', '--count', `${primaryHead}..HEAD`], { config })
    const count = Number.parseInt(result.stdout.trim(), 10)
    return result.ok && Number.isFinite(count) ? count : undefined
  }
}

type Occupants = {
  project: string
  homes: Array<WorktreeHome & Occupant>
  shells: Array<WorktreeShell & { realCwd: string }>
}

function liveHome(info: SessionInfo): WorktreeHome {
  return {
    state: 'live',
    sessionId: info.id,
    ...(info.agent ? { agent: info.agent } : {}),
    ...(info.title ? { title: info.title } : {}),
  }
}

function findListed(view: GitView, path: string): ViewedWorktree {
  const wanted = realpathOrUndefined(path) ?? path
  const found = view.worktrees.find((entry) => entry.path === wanted || entry.listed === path)
  if (!found) {
    fail(404, 'git lists no such worktree for that project')
  }
  return found
}

function deepestContaining(paths: readonly string[], cwd: string): string | undefined {
  let best: string | undefined
  for (const path of paths) {
    if (contained(path, cwd) && (best === undefined || path.length > best.length)) {
      best = path
    }
  }
  return best
}

function firstLine(text: string): string | undefined {
  return (
    text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '') || undefined
  )
}
