import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { projectSubpath, type SessionInfo } from '@workerdeck/protocol'
import { ProjectInfoService } from '../src/services/project-info.ts'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function tempRoot(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wd-worktree-')))
  tempDirs.push(dir)
  return dir
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=wd', '-c', 'user.email=wd@example.invalid', '-c', 'init.defaultBranch=main', ...args], {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    encoding: 'utf8',
  })
}

function repoWithMarker(root: string, marker: string, content: object): string {
  const repo = join(root, 'repo')
  mkdirSync(join(repo, marker), { recursive: true })
  writeFileSync(join(repo, marker, '.workerdeck.json'), JSON.stringify(content))
  git(root, 'init', '-q', repo)
  git(repo, 'add', '-A')
  git(repo, 'commit', '-qm', 'init')
  return repo
}

function infoFor(cwd: string): SessionInfo {
  return { id: 's', status: 'idle', cwd, createdAt: 0, lastSeq: 0, pendingPermissionCount: 0 } as SessionInfo
}

function resolve(cwd: string): SessionInfo {
  return new ProjectInfoService().withProject(infoFor(cwd))
}

describe('linked worktrees', () => {
  it('maps a linked worktree to its main, keeps name and icon from the marker found, and reads the branch', () => {
    const root = tempRoot()
    const repo = repoWithMarker(root, '.', { name: 'Deck', icon: 'rocket' })
    const linked = join(root, 'wt', 'feature')
    git(repo, 'worktree', 'add', '-q', '-b', 'wd/feature', linked)
    mkdirSync(join(linked, 'src'))

    const primary = resolve(repo)
    expect(primary.project).toEqual({ name: 'Deck', root: repo, icon: { type: 'glyph', name: 'rocket' } })
    expect(primary.worktree).toEqual({ root: repo, main: repo, name: 'repo', primary: true, branch: 'main' })

    const inLinked = resolve(join(linked, 'src'))
    expect(inLinked.project).toEqual(primary.project)
    expect(inLinked.worktree).toEqual({ root: linked, main: repo, name: 'feature', primary: false, branch: 'wd/feature' })
  })

  it('keeps a marker in a subfolder working: the root is the main plus the same relative path', () => {
    const root = tempRoot()
    const repo = repoWithMarker(root, 'apps/site', { name: 'Site' })
    const linked = join(root, 'side')
    git(repo, 'worktree', 'add', '-q', '--detach', linked)
    const cwd = join(linked, 'apps', 'site', 'pages')
    mkdirSync(cwd)

    const info = resolve(cwd)
    expect(info.project).toEqual({ name: 'Site', root: join(repo, 'apps', 'site') })
    expect(info.worktree).toEqual({ root: linked, main: repo, name: 'side', primary: false })
    expect(projectSubpath({ info })).toBe('pages')
  })

  it('names an unnamed marker after the main, not the worktree folder', () => {
    const root = tempRoot()
    const repo = repoWithMarker(root, '.', {})
    const linked = join(root, 'other')
    git(repo, 'worktree', 'add', '-q', '-b', 'wd/other', linked)
    expect(resolve(linked).project).toEqual({ name: 'repo', root: repo })
  })

  it('fills the worktree without a marker and adds no project', () => {
    const root = tempRoot()
    const repo = join(root, 'plain')
    git(root, 'init', '-q', repo)
    const info = resolve(repo)
    expect('project' in info).toBe(false)
    expect(info.worktree).toEqual({ root: repo, main: repo, name: 'plain', primary: true, branch: 'main' })
  })

  it('does not map a marker above the repository', () => {
    const root = tempRoot()
    writeFileSync(join(root, '.workerdeck.json'), JSON.stringify({ name: 'Outer' }))
    const repo = join(root, 'inner')
    git(root, 'init', '-q', repo)
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'init')
    const linked = join(root, 'wt')
    git(repo, 'worktree', 'add', '-q', '-b', 'x', linked)
    const info = resolve(linked)
    expect(info.project?.root).toBe(root)
    expect(info.worktree).toMatchObject({ root: linked, main: repo, primary: false })
  })

  it('leaves a worktree of a bare repository unmapped, as before', () => {
    const root = tempRoot()
    const seed = repoWithMarker(root, '.', { name: 'Seed' })
    const bare = join(root, 'bare.git')
    git(root, 'clone', '-q', '--bare', seed, bare)
    const linked = join(root, 'from-bare')
    git(bare, 'worktree', 'add', '-q', linked, 'main')
    const info = resolve(linked)
    expect(info.project).toEqual({ name: 'Seed', root: linked })
    expect('worktree' in info).toBe(false)
  })

  it('leaves a submodule unmapped and without a worktree', () => {
    const root = tempRoot()
    const sub = repoWithMarker(join(root, 'lib'), '.', { name: 'Lib' })
    const parent = join(root, 'parent')
    git(root, 'init', '-q', parent)
    git(parent, '-c', 'protocol.file.allow=always', 'submodule', '-q', 'add', sub, 'vendor/lib')
    const cwd = join(parent, 'vendor', 'lib')
    const info = resolve(cwd)
    expect(info.project).toEqual({ name: 'Lib', root: cwd })
    expect('worktree' in info).toBe(false)
  })

  it('falls back to the main worktree marker a linked worktree does not carry, nearest first', () => {
    const root = tempRoot()
    const repo = join(root, 'repo')
    mkdirSync(join(repo, 'apps', 'site'), { recursive: true })
    writeFileSync(join(repo, 'apps', 'site', 'keep'), '')
    git(root, 'init', '-q', repo)
    git(repo, 'add', '-A')
    git(repo, 'commit', '-qm', 'init')
    const linked = join(root, 'wt', 'feat')
    git(repo, 'worktree', 'add', '-q', '-b', 'feat', linked)
    writeFileSync(join(repo, '.workerdeck.json'), JSON.stringify({ name: 'Deck', icon: 'rocket' }))
    expect(resolve(join(linked, 'apps')).project).toEqual({ name: 'Deck', root: repo, icon: { type: 'glyph', name: 'rocket' } })
    expect(resolve(linked).worktree).toMatchObject({ root: linked, main: repo, primary: false })

    writeFileSync(join(repo, 'apps', 'site', '.workerdeck.json'), '{}')
    mkdirSync(join(linked, 'apps', 'site', 'pages'))
    expect(resolve(join(linked, 'apps', 'site', 'pages')).project).toEqual({ name: 'site', root: join(repo, 'apps', 'site') })

    writeFileSync(join(linked, '.workerdeck.json'), JSON.stringify({ name: 'Own' }))
    expect(resolve(join(linked, 'apps')).project).toEqual({ name: 'Own', root: repo })
  })

  it('maps by the repository holding the marker, even from a nested repository or submodule below it', () => {
    const root = tempRoot()
    const repo = repoWithMarker(root, '.', { name: 'Deck' })
    const linked = join(root, 'wt', 'feat')
    git(repo, 'worktree', 'add', '-q', '-b', 'feat', linked)
    const nested = join(linked, 'vendor', 'nested')
    git(root, 'init', '-q', nested)
    mkdirSync(join(nested, 'src'))
    const inNested = resolve(join(nested, 'src'))
    expect(inNested.project).toEqual({ name: 'Deck', root: repo })
    expect(inNested.worktree).toMatchObject({ root: nested, main: nested, primary: true })

    const sub = join(linked, 'sub')
    mkdirSync(join(sub, 'src'), { recursive: true })
    mkdirSync(join(root, 'modules', 'sub'), { recursive: true })
    writeFileSync(join(sub, '.git'), `gitdir: ${join(root, 'modules', 'sub')}\n`)
    const inSub = resolve(join(sub, 'src'))
    expect(inSub.project).toEqual({ name: 'Deck', root: repo })
    expect('worktree' in inSub).toBe(false)
  })

  it('refuses a forged pointer that claims another repository', () => {
    const root = tempRoot()
    const victim = repoWithMarker(root, '.', { name: 'Victim' })
    const forger = join(root, 'forger')
    mkdirSync(join(forger, 'forged'), { recursive: true })
    writeFileSync(join(forger, '.workerdeck.json'), JSON.stringify({ name: 'Forger' }))
    writeFileSync(join(forger, '.git'), `gitdir: ${join(forger, 'forged')}\n`)
    writeFileSync(join(forger, 'forged', 'commondir'), join(victim, '.git'))
    writeFileSync(join(forger, 'forged', 'HEAD'), 'ref: refs/heads/main\n')
    const info = resolve(forger)
    expect(info.project).toEqual({ name: 'Forger', root: forger })
    expect('worktree' in info).toBe(false)
  })

  it('reads a CRLF pointer and drops an oversized or control-character branch', () => {
    const root = tempRoot()
    const repo = repoWithMarker(root, '.', { name: 'Deck' })
    const linked = join(root, 'crlf')
    git(repo, 'worktree', 'add', '-q', '-b', 'crlf', linked)
    writeFileSync(join(linked, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'crlf')}\r\n`)
    expect(resolve(linked).worktree).toMatchObject({ main: repo, primary: false, branch: 'crlf' })

    const head = join(repo, '.git', 'worktrees', 'crlf', 'HEAD')
    writeFileSync(head, `ref: refs/heads/${'b'.repeat(300)}\n`)
    expect('branch' in resolve(join(linked, '.')).worktree!).toBe(false)
  })
})
