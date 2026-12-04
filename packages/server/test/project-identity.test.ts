import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ProjectIdentity, SessionInfo } from '@workerdeck/protocol'
import { createWorkerServer } from '../src/index.ts'
import { fakeHarness, gatewayFixture, listenOn } from './helpers.ts'

const { servers, stateDir, cleanup } = gatewayFixture('wd-project-identity-')
afterEach(cleanup)

async function fixture() {
  const base = realpathSync(await stateDir())
  const root = join(base, 'root')
  const outside = join(base, 'outside')
  mkdirSync(root)
  mkdirSync(outside)
  const harness = fakeHarness()
  const server = createWorkerServer({
    allowUnauthenticated: true,
    allowedCwdRoots: [root],
    buildRunnerConfig: (req) => ({ ...req, queryFn: harness.queryFn }),
  })
  servers.push(server)
  const { base: url } = await listenOn(server)
  return { root, outside, url }
}

async function call<T>(url: string, path: string, method = 'GET', body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(`${url}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: res.status, body: (await res.json()) as T }
}

function put(url: string, body: unknown) {
  return call<ProjectIdentity & { error?: string }>(url, '/projects/identity', 'PUT', body)
}

describe('project identity route', () => {
  it('writes a project file, and sessions in the folder pick it up at once', async () => {
    const { root, url } = await fixture()
    const dir = join(root, 'app')
    mkdirSync(dir)
    const created = await call<{ session: SessionInfo }>(url, '/sessions', 'POST', { cwd: dir })
    expect(created.body.session.project).toBeUndefined()

    const before = await call<ProjectIdentity>(url, `/projects/identity?dir=${encodeURIComponent(dir)}`)
    expect(before.body).toEqual({ dir, marker: false })

    const written = await put(url, { dir, name: '  Atlas  ', glyph: 'rocket' })
    expect(written.status).toBe(201)
    expect(written.body).toMatchObject({
      dir,
      marker: true,
      project: { name: 'Atlas', root: dir, icon: { type: 'glyph', name: 'rocket' } },
    })
    expect(JSON.parse(readFileSync(join(dir, '.workerdeck.json'), 'utf8'))).toEqual({ name: 'Atlas', icon: 'rocket' })

    const listed = await call<{ sessions: SessionInfo[] }>(url, '/sessions')
    expect(listed.body.sessions.find((s) => s.id === created.body.session.id)?.project).toMatchObject({ name: 'Atlas' })
  })

  it('refuses an existing project file, a symlinked one, and never follows the link', async () => {
    const { root, outside, url } = await fixture()
    const taken = join(root, 'taken')
    mkdirSync(taken)
    writeFileSync(join(taken, '.workerdeck.json'), '{"name":"Kept"}')
    expect((await put(url, { dir: taken, name: 'New' })).status).toBe(409)
    expect(readFileSync(join(taken, '.workerdeck.json'), 'utf8')).toBe('{"name":"Kept"}')

    const linked = join(root, 'linked')
    mkdirSync(linked)
    const target = join(outside, 'target.json')
    symlinkSync(target, join(linked, '.workerdeck.json'))
    expect((await put(url, { dir: linked, name: 'New' })).status).toBe(409)
    expect(existsSync(target)).toBe(false)
    expect(lstatSync(join(linked, '.workerdeck.json')).isSymbolicLink()).toBe(true)
  })

  it('refuses folders outside the roots, missing folders, files and bad fields', async () => {
    const { root, outside, url } = await fixture()
    const file = join(root, 'file.txt')
    writeFileSync(file, '')
    const escape = join(root, 'escape')
    symlinkSync(outside, escape)
    expect((await put(url, { dir: outside, name: 'X' })).status).toBe(403)
    expect((await put(url, { dir: escape, name: 'X' })).status).toBe(403)
    expect((await put(url, { dir: 'relative', name: 'X' })).status).toBe(400)
    expect((await put(url, { dir: join(root, 'missing'), name: 'X' })).status).toBe(404)
    const missing = await call<{ code?: string }>(url, `/projects/identity?dir=${encodeURIComponent(join(root, 'missing'))}`)
    expect([missing.status, missing.body.code]).toEqual([404, 'folder-missing'])
    expect((await put(url, { dir: file, name: 'X' })).status).toBe(400)
    expect((await put(url, { dir: root, name: 'x'.repeat(81) })).status).toBe(400)
    expect((await put(url, { dir: root, name: 'a\nb' })).status).toBe(400)
    expect((await put(url, { dir: root, glyph: './icon.png' })).status).toBe(400)
    expect((await put(url, { dir: root, glyph: 7 })).status).toBe(400)
    expect(existsSync(join(root, '.workerdeck.json'))).toBe(false)
    expect((await call(url, `/projects/identity?dir=${encodeURIComponent(outside)}`)).status).toBe(403)
  })

  it('writes an empty identity named after the folder, and refuses a second write', async () => {
    const { root, url } = await fixture()
    const dir = join(root, 'plain-folder')
    mkdirSync(dir)
    const written = await put(url, { dir })
    expect(written.status).toBe(201)
    expect(written.body).toMatchObject({ marker: true, project: { name: 'plain-folder', root: realpathSync(dir) } })
    expect(readFileSync(join(dir, '.workerdeck.json'), 'utf8')).toBe('{}\n')
    expect((await put(url, { dir })).status).toBe(409)
  })

  it('accepts a linked worktree of a repository inside the roots', async () => {
    const { root, outside, url } = await fixture()
    const repo = join(root, 'repo')
    mkdirSync(repo)
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=wd', '-c', 'user.email=wd@example.invalid', '-c', 'init.defaultBranch=main', ...args], {
        cwd,
        env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      })
    git(root, 'init', '-q', repo)
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'init')
    const linked = join(outside, 'feat')
    git(repo, 'worktree', 'add', '-q', '-b', 'wd/feat', linked)
    const written = await put(url, { dir: linked, glyph: 'zap' })
    expect(written.status).toBe(201)
    expect(JSON.parse(readFileSync(join(linked, '.workerdeck.json'), 'utf8'))).toEqual({ icon: 'zap' })
  })
})
