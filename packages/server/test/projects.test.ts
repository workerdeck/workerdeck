import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CreateProjectResponse, ListSessionsResponse, ProjectEntry } from '@workerdeck/protocol'
import { createMemoryProjectRootsStore, createWorkerServer } from '../src/index.ts'
import { fakeHarness, gatewayFixture, listenOn } from './helpers.ts'

const { servers, stateDir, cleanup } = gatewayFixture('wd-projects-')
afterEach(cleanup)

const HOME = mkdtempSync(join(tmpdir(), 'wd-projects-home-'))
const CLAUDE_CONFIG = join(HOME, '.claude')
beforeAll(() => {
  mkdirSync(CLAUDE_CONFIG)
  vi.stubEnv('HOME', HOME)
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
})
afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(HOME, { recursive: true, force: true })
})

async function fixture(projectStore = createMemoryProjectRootsStore()) {
  const base = realpathSync(await stateDir())
  const root = join(base, 'root')
  mkdirSync(root)
  const harness = fakeHarness()
  const server = createWorkerServer({
    allowUnauthenticated: true,
    allowedCwdRoots: [root],
    profiles: [{ name: 'default', configDir: CLAUDE_CONFIG }],
    projectStore,
    buildRunnerConfig: (req) => ({ ...req, queryFn: harness.queryFn }),
  })
  servers.push(server)
  const { base: url } = await listenOn(server)
  return { base, root, url }
}

async function call<T>(url: string, path: string, method = 'GET', body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${url}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await res.text()
  return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T }
}

async function listed(url: string): Promise<ProjectEntry[] | undefined> {
  return (await call<ListSessionsResponse>(url, '/sessions')).body.projects
}

describe('projects route', () => {
  it('creates a project without an agent, writes its file once, and lists it with the sessions', async () => {
    const { root, url } = await fixture()
    const dir = join(root, 'atlas')
    mkdirSync(dir)
    expect(await listed(url)).toEqual([])

    const created = await call<CreateProjectResponse>(url, '/projects', 'POST', { dir, name: 'Atlas', glyph: 'rocket' })
    expect(created.status).toBe(201)
    expect(created.body).toEqual({
      created: true,
      project: { root: dir, name: 'Atlas', icon: { type: 'glyph', name: 'rocket' } },
    })
    expect(JSON.parse(readFileSync(join(dir, '.workerdeck.json'), 'utf8'))).toEqual({ name: 'Atlas', icon: 'rocket' })
    expect(await listed(url)).toEqual([created.body.project])

    const again = await call<CreateProjectResponse>(url, '/projects', 'POST', { dir: join(dir), name: 'Ignored' })
    expect(again.status).toBe(200)
    expect(again.body.created).toBe(false)
    expect(JSON.parse(readFileSync(join(dir, '.workerdeck.json'), 'utf8')).name).toBe('Atlas')
  })

  it('registers the enclosing project for a subfolder, and refuses an unreadable project file', async () => {
    const { root, url } = await fixture()
    const dir = join(root, 'atlas')
    mkdirSync(join(dir, 'packages', 'web'), { recursive: true })
    writeFileSync(join(dir, '.workerdeck.json'), '{"name":"Atlas"}')
    const sub = await call<CreateProjectResponse>(url, '/projects', 'POST', { dir: join(dir, 'packages', 'web') })
    expect(sub).toMatchObject({ status: 200, body: { created: false, project: { root: dir, name: 'Atlas' } } })

    const broken = join(root, 'broken')
    mkdirSync(broken)
    writeFileSync(join(broken, '.workerdeck.json'), '{not json')
    const refused = await call<{ error: string }>(url, '/projects', 'POST', { dir: broken })
    expect(refused.status).toBe(409)
    expect(refused.body.error).toContain('.workerdeck.json')
    expect(await listed(url)).toHaveLength(1)
  })

  it('refuses a folder outside the roots, a missing one, and a linked worktree without a project', async () => {
    const { base, root, url } = await fixture()
    const outside = join(base, 'outside')
    mkdirSync(outside)
    expect((await call(url, '/projects', 'POST', { dir: outside })).status).toBe(403)
    expect((await call(url, '/projects', 'POST', { dir: join(root, 'nope') })).status).toBe(404)
    expect((await call(url, '/projects', 'GET')).status).toBe(405)

    const main = join(root, 'main')
    mkdirSync(main)
    const git = (...args: string[]) => execFileSync('git', args, { cwd: main, stdio: 'ignore' })
    git('init', '-q', '-b', 'main')
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init')
    git('worktree', 'add', '-q', join(root, 'linked'))
    expect((await call(url, '/projects', 'POST', { dir: join(root, 'linked') })).status).toBe(409)
  })

  it('keeps an agent-created project after its agent, until it is removed', async () => {
    const { root, url } = await fixture()
    const dir = join(root, 'pip')
    mkdirSync(dir)
    writeFileSync(join(dir, '.workerdeck.json'), '{"name":"Pip"}')
    const plain = join(root, 'plain')
    mkdirSync(plain)
    expect((await call(url, '/agents', 'POST', { name: 'Wren', config: { cwd: dir } })).status).toBe(201)
    expect((await call(url, '/agents', 'POST', { name: 'Moss', config: { cwd: plain } })).status).toBe(201)
    expect(await listed(url)).toEqual([{ root: dir, name: 'Pip' }])

    expect((await call(url, `/projects?root=${encodeURIComponent(`${dir}/`)}`, 'DELETE')).status).toBe(204)
    expect(await listed(url)).toEqual([])
  })

  it('drops a project that no longer resolves to itself and flags one whose folder is gone', async () => {
    const store = createMemoryProjectRootsStore()
    const { root, url } = await fixture(store)
    const kept = join(root, 'kept')
    const moved = join(root, 'moved')
    mkdirSync(kept)
    mkdirSync(moved)
    for (const dir of [kept, moved]) {
      expect((await call(url, '/projects', 'POST', { dir })).status).toBe(201)
    }
    rmSync(join(moved, '.workerdeck.json'))
    rmSync(kept, { recursive: true })
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + 10 * 60_000)
      expect(await listed(url)).toEqual([{ root: kept, name: 'kept', missing: true }])
    } finally {
      vi.useRealTimers()
    }
    expect(store.list()).toEqual([kept, moved])
  })
})
