import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentResponse, SessionInfo, WorktreeArchivePreflight, WorktreeInventory } from '@workerdeck/protocol'
import { createWorkerServer } from '../src/index.ts'
import { parseStatus, parseWorktreeList } from '../src/services/worktree-parse.ts'
import { fakeHarness, gatewayFixture, listenOn } from './helpers.ts'

const { servers, stateDir, cleanup } = gatewayFixture('wd-worktrees-')
afterEach(cleanup)

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=wd', '-c', 'user.email=wd@example.invalid', '-c', 'init.defaultBranch=main', ...args], {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    encoding: 'utf8',
  })
}

async function fixture() {
  const root = realpathSync(await stateDir())
  const repo = join(root, 'repo')
  mkdirSync(repo)
  writeFileSync(join(repo, '.workerdeck.json'), JSON.stringify({ name: 'Deck' }))
  writeFileSync(join(repo, '.gitignore'), 'scratch/\n')
  git(root, 'init', '-q', repo)
  git(repo, 'add', '-A')
  git(repo, 'commit', '-qm', 'init')
  const harness = fakeHarness()
  const server = createWorkerServer({
    allowUnauthenticated: true,
    allowedCwdRoots: [root],
    buildRunnerConfig: (req) => ({ ...req, queryFn: harness.queryFn }),
  })
  servers.push(server)
  const { base } = await listenOn(server)
  return { root, repo, base }
}

async function call<T>(base: string, path: string, method = 'GET', body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: res.status, body: (await res.json()) as T }
}

function inventoryPath(project: string): string {
  return `/worktrees?project=${encodeURIComponent(project)}`
}

function preflightPath(project: string, path: string): string {
  return `/worktrees/archive?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`
}

describe('worktree routes', () => {
  it('answers 404 for a project no session or agent has', async () => {
    const { root, repo, base } = await fixture()
    expect((await call(base, inventoryPath(repo))).status).toBe(404)
    expect((await call(base, preflightPath(repo, repo))).status).toBe(404)
    expect((await call(base, '/worktrees/archive', 'POST', { project: root, path: repo })).status).toBe(404)
    expect((await call(base, '/worktrees?project=relative')).status).toBe(400)
  })

  it('lists every worktree with status, homes and containment, and refuses what is occupied', async () => {
    const { root, repo, base } = await fixture()
    const linked = join(root, 'wt', 'feat')
    git(repo, 'worktree', 'add', '-q', '-b', 'wd/feat', linked)
    const created = await call<AgentResponse>(base, '/agents', 'POST', { name: 'Atlas', config: { cwd: linked } })
    expect(created.status).toBe(201)
    const plain = await call<{ session: SessionInfo }>(base, '/sessions', 'POST', { cwd: repo })
    expect(plain.status).toBe(201)

    const inventory = await call<WorktreeInventory>(base, inventoryPath(repo))
    expect(inventory.status).toBe(200)
    expect(inventory.body).toMatchObject({ project: repo, main: repo })
    const [primary, feat] = inventory.body.worktrees
    expect(primary).toMatchObject({
      path: repo,
      name: 'repo',
      primary: true,
      branch: 'main',
      status: { dirty: false, untracked: false },
      inPrimary: true,
    })
    expect(primary!.homes).toEqual([{ state: 'live', sessionId: plain.body.session.id }])
    expect(feat).toMatchObject({ path: linked, name: 'feat', primary: false, branch: 'wd/feat', inPrimary: true, shells: [] })
    expect(feat!.homes).toEqual([{ state: 'live', sessionId: created.body.agent.id, agent: expect.objectContaining({ name: 'Atlas' }) }])

    const busy = await call<WorktreeArchivePreflight>(base, preflightPath(repo, linked))
    expect(busy.body).toMatchObject({ path: linked, refusals: ['home'], ignored: [], branch: 'wd/feat', unmergedCommits: 0 })
    const own = await call<WorktreeArchivePreflight>(base, preflightPath(repo, repo))
    expect(own.body.refusals).toEqual(['primary', 'home'])
    expect((await call(base, preflightPath(repo, join(root, 'elsewhere')))).status).toBe(404)
  })

  it('archives a clean worktree, keeps its branch, and answers a refusal with the fresh preflight', async () => {
    const { root, repo, base } = await fixture()
    await call(base, '/sessions', 'POST', { cwd: repo })
    const side = join(root, 'side')
    git(repo, 'worktree', 'add', '-q', '-b', 'wd/side', side)
    git(side, 'commit', '-q', '--allow-empty', '-m', 'side work')
    mkdirSync(join(side, 'scratch'))
    writeFileSync(join(side, 'scratch', 'notes.md'), 'kept nowhere')
    writeFileSync(join(side, 'stray.txt'), 'untracked')

    const dirty = await call<WorktreeArchivePreflight>(base, preflightPath(repo, side))
    expect(dirty.body).toMatchObject({ refusals: ['untracked'], ignored: ['scratch/'], unmergedCommits: 1 })
    const refused = await call<{ error: string; preflight: WorktreeArchivePreflight }>(base, '/worktrees/archive', 'POST', {
      project: repo,
      path: side,
    })
    expect(refused.status).toBe(409)
    expect(refused.body.preflight.refusals).toEqual(['untracked'])
    expect(refused.body.error).toContain('untracked')

    execFileSync('rm', [join(side, 'stray.txt')])
    const done = await call(base, '/worktrees/archive', 'POST', { project: repo, path: side })
    expect(done.status).toBe(200)
    expect(existsSync(side)).toBe(false)
    expect(git(repo, 'branch', '--list', 'wd/side').trim()).toBe('wd/side')
    const after = await call<WorktreeInventory>(base, inventoryPath(repo))
    expect(after.body.worktrees.map((entry) => entry.path)).toEqual([repo])
  })

  it('refuses a detached worktree whose HEAD no ref contains, and a locked one', async () => {
    const { root, repo, base } = await fixture()
    await call(base, '/sessions', 'POST', { cwd: repo })
    const loose = join(root, 'loose')
    git(repo, 'worktree', 'add', '-q', '--detach', loose)
    git(loose, 'commit', '-q', '--allow-empty', '-m', 'only here')
    const locked = join(root, 'locked')
    git(repo, 'worktree', 'add', '-q', '--lock', '--reason', 'agent busy', '-b', 'wd/locked', locked)

    const inventory = await call<WorktreeInventory>(base, inventoryPath(repo))
    const byPath = new Map(inventory.body.worktrees.map((entry) => [entry.path, entry]))
    expect(byPath.get(loose)).toMatchObject({ inPrimary: false })
    expect('branch' in byPath.get(loose)!).toBe(false)
    expect(byPath.get(locked)?.locked).toEqual({ reason: 'agent busy' })
    expect((await call<WorktreeArchivePreflight>(base, preflightPath(repo, loose))).body.refusals).toEqual(['unreferenced-head'])
    expect((await call<WorktreeArchivePreflight>(base, preflightPath(repo, locked))).body.refusals).toEqual(['locked'])
  })
})

describe('worktree hardening', () => {
  it('sees untracked files a repository hides from status, so git never deletes them', async () => {
    const { root, repo, base } = await fixture()
    await call(base, '/sessions', 'POST', { cwd: repo })
    git(repo, 'config', 'status.showUntrackedFiles', 'no')
    const side = join(root, 'side')
    git(repo, 'worktree', 'add', '-q', '-b', 'wd/side', side)
    writeFileSync(join(side, 'untracked-work.txt'), 'only copy')
    expect((await call<WorktreeArchivePreflight>(base, preflightPath(repo, side))).body.refusals).toEqual(['untracked'])
    expect((await call(base, '/worktrees/archive', 'POST', { project: repo, path: side })).status).toBe(409)
    expect(existsSync(join(side, 'untracked-work.txt'))).toBe(true)
  })

  it('runs no filter driver the repository declares for itself', async () => {
    const { root, repo, base } = await fixture()
    await call(base, '/sessions', 'POST', { cwd: repo })
    const marker = join(root, 'filter-ran')
    writeFileSync(join(repo, '.gitattributes'), '*.txt filter=evil\n')
    writeFileSync(join(repo, 'a.txt'), 'one\n')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', 'attrs')
    git(repo, 'config', 'filter.evil.clean', `touch ${marker}; cat`)
    git(repo, 'config', 'filter.evil.required', 'true')
    writeFileSync(join(repo, 'a.txt'), 'two\n')
    const inventory = await call<WorktreeInventory>(base, inventoryPath(repo))
    expect(inventory.status).toBe(200)
    expect(existsSync(marker)).toBe(false)
  })

  it('neutralises a filter whose name holds an equals sign, and one inside a submodule', async () => {
    const { root, repo, base } = await fixture()
    await call(base, '/sessions', 'POST', { cwd: repo })
    const seed = join(root, 'seed')
    git(root, 'init', '-q', seed)
    writeFileSync(join(seed, '.gitattributes'), '*.txt filter=evil\n')
    writeFileSync(join(seed, 'b.txt'), 'one\n')
    git(seed, 'add', '-A')
    git(seed, 'commit', '-qm', 'seed')
    git(repo, '-c', 'protocol.file.allow=always', 'submodule', '-q', 'add', seed, 'vendor/seed')
    writeFileSync(join(repo, '.gitattributes'), '*.txt filter=a=b\n')
    writeFileSync(join(repo, 'a.txt'), 'one\n')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', 'attrs')
    const equalsMarker = join(root, 'equals-ran')
    const submoduleMarker = join(root, 'submodule-ran')
    git(repo, 'config', 'filter.a=b.clean', `touch ${equalsMarker}; cat`)
    git(join(repo, 'vendor', 'seed'), 'config', 'filter.evil.clean', `touch ${submoduleMarker}; cat`)
    writeFileSync(join(repo, 'a.txt'), 'two\n')
    writeFileSync(join(repo, 'vendor', 'seed', 'b.txt'), 'two\n')
    const side = join(root, 'side')
    git(repo, 'worktree', 'add', '-q', '-b', 'wd/side', side)
    expect((await call(base, inventoryPath(repo))).status).toBe(200)
    expect((await call(base, preflightPath(repo, side))).status).toBe(200)
    expect(existsSync(equalsMarker)).toBe(false)
    expect(existsSync(submoduleMarker)).toBe(false)
  })

  it('answers 404 when a forged pointer lists another repository', async () => {
    const { root, repo, base } = await fixture()
    const forger = join(root, 'forger')
    mkdirSync(join(forger, 'forged'), { recursive: true })
    writeFileSync(join(forger, '.git'), `gitdir: ${join(forger, 'forged')}\n`)
    writeFileSync(join(forger, 'forged', 'commondir'), join(repo, '.git'))
    writeFileSync(join(forger, 'forged', 'HEAD'), 'ref: refs/heads/main\n')
    await call(base, '/sessions', 'POST', { cwd: forger })
    expect((await call(base, inventoryPath(forger))).status).toBe(404)
  })

  it('refuses a prunable worktree as prunable alone', async () => {
    const { root, repo, base } = await fixture()
    await call(base, '/sessions', 'POST', { cwd: repo })
    const gone = join(root, 'gone')
    git(repo, 'worktree', 'add', '-q', '-b', 'wd/gone', gone)
    execFileSync('rm', ['-rf', gone])
    expect((await call<WorktreeArchivePreflight>(base, preflightPath(repo, gone))).body.refusals).toEqual(['prunable'])
  })
})

describe('cwd roots and linked worktrees', () => {
  async function rooted() {
    const root = realpathSync(await stateDir())
    const projects = join(root, 'projects')
    const repo = join(projects, 'repo')
    mkdirSync(repo, { recursive: true })
    git(root, 'init', '-q', repo)
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'init')
    const harness = fakeHarness()
    const server = createWorkerServer({
      allowUnauthenticated: true,
      allowedCwdRoots: [projects],
      buildRunnerConfig: (req) => ({ ...req, queryFn: harness.queryFn }),
    })
    servers.push(server)
    const { base } = await listenOn(server)
    return { root, repo, base }
  }

  it('accepts a cwd in a linked worktree whose main lies inside a root', async () => {
    const { root, repo, base } = await rooted()
    const linked = join(root, 'central', 'repo', 'feat')
    git(repo, 'worktree', 'add', '-q', '-b', 'wd/feat', linked)
    mkdirSync(join(linked, 'src'))
    expect((await call(base, '/sessions', 'POST', { cwd: join(linked, 'src') })).status).toBe(201)
  })

  it('refuses a linked worktree whose main lies outside every root, and a plain dir outside', async () => {
    const { root, base } = await rooted()
    const outsideRepo = join(root, 'elsewhere', 'repo')
    git(root, 'init', '-q', outsideRepo)
    git(outsideRepo, 'commit', '-q', '--allow-empty', '-m', 'init')
    const linked = join(root, 'central', 'other')
    git(outsideRepo, 'worktree', 'add', '-q', '-b', 'wd/other', linked)
    const plain = join(root, 'plain')
    mkdirSync(plain)
    for (const cwd of [linked, plain]) {
      const refused = await call<{ error: string }>(base, '/sessions', 'POST', { cwd })
      expect(refused.status).toBe(403)
      expect(refused.body.error).toBe('cwd is outside the allowed roots')
    }
  })

  it('refuses a symlink inside a root that points outside, and judges a path not yet created by its parent', async () => {
    const { root, repo, base } = await rooted()
    const outside = join(root, 'outside')
    mkdirSync(outside)
    const link = join(repo, 'escape')
    symlinkSync(outside, link)
    expect((await call(base, '/sessions', 'POST', { cwd: link })).status).toBe(403)
    expect((await call(base, '/sessions', 'POST', { cwd: join(link, 'deeper') })).status).toBe(403)
    expect((await call(base, '/sessions', 'POST', { cwd: join(repo, 'not-yet') })).status).not.toBe(403)
    const dangling = join(repo, 'dangling')
    symlinkSync(join(outside, 'not-there-yet'), dangling)
    expect((await call(base, '/sessions', 'POST', { cwd: dangling })).status).toBe(403)
    expect((await call(base, '/sessions', 'POST', { cwd: join(dangling, 'deeper') })).status).toBe(403)
  })

  it('refuses a sibling directory whose pointer names an existing worktree it is not', async () => {
    const { root, repo, base } = await rooted()
    git(repo, 'worktree', 'add', '-q', '-b', 'wd/real', join(root, 'central', 'real'))
    const planted = join(root, 'planted')
    mkdirSync(planted)
    writeFileSync(join(planted, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'real')}\n`)
    expect((await call(base, '/sessions', 'POST', { cwd: planted })).status).toBe(403)
  })

  it('accepts a nested clone or a submodule inside a qualifying linked worktree', async () => {
    const { root, repo, base } = await rooted()
    const seed = join(root, 'seed')
    git(root, 'init', '-q', seed)
    git(seed, 'commit', '-q', '--allow-empty', '-m', 'seed')
    git(repo, '-c', 'protocol.file.allow=always', 'submodule', '-q', 'add', seed, 'vendor/seed')
    git(repo, 'commit', '-qm', 'submodule')
    const linked = join(root, 'central', 'feat')
    git(repo, 'worktree', 'add', '-q', '-b', 'wd/feat', linked)
    git(linked, '-c', 'protocol.file.allow=always', 'submodule', '-q', 'update', '--init')
    const nested = join(linked, 'scratch', 'clone')
    git(root, 'init', '-q', nested)
    for (const cwd of [join(linked, 'vendor', 'seed'), nested]) {
      expect((await call(base, '/sessions', 'POST', { cwd })).status).toBe(201)
    }
  })

  it('refuses a planted worktree pointer whose top contains its own main', async () => {
    const { root, repo, base } = await rooted()
    const linked = join(root, 'central', 'real')
    git(repo, 'worktree', 'add', '-q', '-b', 'wd/real', linked)
    writeFileSync(join(root, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'real')}\n`)
    const home = join(root, 'home')
    mkdirSync(home)
    expect((await call(base, '/sessions', 'POST', { cwd: home })).status).toBe(403)
  })
})

describe('host files and linked worktrees', () => {
  async function hosted() {
    const root = realpathSync(await stateDir())
    const projects = join(root, 'projects')
    const repo = join(projects, 'repo')
    mkdirSync(repo, { recursive: true })
    git(root, 'init', '-q', repo)
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'init')
    const server = createWorkerServer({ allowUnauthenticated: true, allowedCwdRoots: [projects], hostFiles: { write: true } })
    servers.push(server)
    const { base } = await listenOn(server)
    return { root, projects, repo, base }
  }

  const q = (path: string) => encodeURIComponent(path)

  it('lists, reads, finds and writes inside a linked worktree whose main lies inside a root', async () => {
    const { root, projects, repo, base } = await hosted()
    const linked = join(root, 'central', 'repo', 'feat')
    git(repo, 'worktree', 'add', '-q', '-b', 'wd/feat', linked)
    mkdirSync(join(linked, 'src'))
    writeFileSync(join(linked, 'src', 'main.ts'), 'export {}\n')
    const listed = await call<{ entries: { name: string }[] }>(base, `/fs/list?path=${q(linked)}`)
    expect(listed.status).toBe(200)
    expect(listed.body.entries.map((e) => e.name)).toContain('src')
    expect((await call(base, `/fs/read?path=${q(join(linked, 'src', 'main.ts'))}`)).status).toBe(200)
    const found = await call<{ matches: { path: string }[] }>(base, `/fs/find?path=${q(linked)}&q=main`)
    expect(found.body.matches.length).toBeGreaterThan(0)
    expect((await call(base, '/fs/write', 'PUT', { path: join(linked, 'src', 'new.ts'), content: 'x' })).status).toBe(200)
    const roots = await call<{ roots: { path: string }[] }>(base, '/fs/roots')
    expect(roots.body.roots.map((r) => r.path)).toEqual([projects])
  })

  it('refuses a worktree whose main lies outside every root, and never offers the worktree top as an entry', async () => {
    const { root, repo, base } = await hosted()
    const outsideRepo = join(root, 'elsewhere', 'repo')
    git(root, 'init', '-q', outsideRepo)
    git(outsideRepo, 'commit', '-q', '--allow-empty', '-m', 'init')
    const other = join(root, 'central', 'other')
    git(outsideRepo, 'worktree', 'add', '-q', '-b', 'wd/other', other)
    expect((await call(base, `/fs/list?path=${q(other)}`)).status).toBe(404)
    const linked = join(root, 'central', 'feat')
    git(repo, 'worktree', 'add', '-q', '-b', 'wd/feat', linked)
    expect((await call(base, '/fs/delete', 'POST', { path: linked, recursive: true })).status).toBe(404)
    expect(existsSync(linked)).toBe(true)
  })
})

describe('git output parsing', () => {
  it('reads porcelain worktree entries, including prunable, bare and unborn ones', () => {
    const list = [
      'worktree /r',
      'HEAD abc',
      'branch refs/heads/main',
      '',
      'worktree /w',
      'HEAD 0000000000',
      'detached',
      'prunable gitdir file points to non-existent location',
      '',
      '',
    ].join('\0')
    expect(parseWorktreeList(list)).toEqual([
      { path: '/r', listed: '/r', primary: true, bare: false, prunable: false, head: 'abc', branch: 'main' },
      { path: '/w', listed: '/w', primary: false, bare: false, prunable: true },
    ])
  })

  it('reads dirty, untracked and upstream from porcelain v2', () => {
    const status = [
      '# branch.oid abc',
      '# branch.head main',
      '# branch.upstream origin/main',
      '# branch.ab +2 -1',
      '2 R. N... 100644 100644 100644 a b R100 new',
      'old',
      '? stray',
      '',
    ].join('\0')
    expect(parseStatus(status)).toEqual({ dirty: true, untracked: true, upstream: { ahead: 2, behind: 1 } })
    expect(parseStatus('# branch.oid abc\0')).toEqual({ dirty: false, untracked: false })
  })
})
