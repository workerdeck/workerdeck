import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import type { SessionWorktree } from '@workerdeck/protocol'
import { CONTROL_RE } from '../lib/http.ts'
import { readContained } from './host-files.ts'

const MAX_GIT_POINTER_BYTES = 4096
const GITDIR_RE = /^gitdir:[ \t]*([^\r\n]+?)[ \t]*\r?$/m
const HEAD_BRANCH_RE = /^ref:[ \t]*refs\/heads\/([^\r\n]+?)[ \t]*\r?$/m
const MAX_BRANCH_CHARS = 255

export function hasDotGit(dir: string): boolean {
  try {
    lstatSync(join(dir, '.git'))
    return true
  } catch {
    return false
  }
}

// A linked worktree maps to its main only when the common dir is that main's own `.git` directory, which rules out
// bare repositories, submodules and `--separate-git-dir` layouts; the admin dir must sit in that common dir and point
// back at this `.git`, so a forged `.git` file cannot claim another repository's identity.
export function readWorktree(top: string): SessionWorktree | undefined {
  const dotGit = join(top, '.git')
  let stat
  try {
    stat = lstatSync(dotGit)
  } catch {
    return undefined
  }
  if (stat.isDirectory()) {
    return { root: top, main: top, name: basename(top), primary: true, ...branchOf(dotGit) }
  }
  const gitdirLine = GITDIR_RE.exec(readPointer(dotGit) ?? '')?.[1]
  if (!gitdirLine) {
    return undefined
  }
  const gitdir = resolve(top, gitdirLine)
  const commondir = readPointer(join(gitdir, 'commondir'))?.trim()
  if (!commondir) {
    return undefined
  }
  const common = realpathOrUndefined(resolve(gitdir, commondir))
  if (!common) {
    return undefined
  }
  const main = dirname(common)
  const adminDir = realpathOrUndefined(gitdir)
  const backlink = readPointer(join(gitdir, 'gitdir'))?.trim()
  if (
    main === top ||
    !adminDir ||
    dirname(adminDir) !== join(common, 'worktrees') ||
    !backlink ||
    !pointsBack(adminDir, backlink, dotGit) ||
    realpathOrUndefined(join(main, '.git')) !== common
  ) {
    return undefined
  }
  return { root: top, main, name: basename(top), primary: false, ...branchOf(gitdir) }
}

function pointsBack(adminDir: string, backlink: string, dotGit: string): boolean {
  const target = realpathOrUndefined(resolve(adminDir, backlink))
  return target !== undefined && target === realpathOrUndefined(dotGit)
}

function branchOf(gitdir: string): { branch?: string } {
  const branch = HEAD_BRANCH_RE.exec(readPointer(join(gitdir, 'HEAD')) ?? '')?.[1]
  return branch && branch.length <= MAX_BRANCH_CHARS && !CONTROL_RE.test(branch) ? { branch } : {}
}

function readPointer(path: string): string | undefined {
  try {
    if (lstatSync(path).size > MAX_GIT_POINTER_BYTES) {
      return undefined
    }
  } catch {
    return undefined
  }
  const read = readContained(path)
  return read.ok ? read.data.toString('utf8') : undefined
}

export function realpathOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

export function checkoutOf(cwd: string): string {
  const start = realpathSync(cwd)
  for (let dir = start; ; dir = dirname(dir)) {
    if (hasDotGit(dir)) {
      return dir
    }
    if (dirname(dir) === dir) {
      return start
    }
  }
}
