import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { hasDotGit, readWorktree, realpathOrUndefined } from './git-worktree.ts'
import { contained } from './host-files.ts'

export function cwdAllowed(cwd: string, roots: string[] | undefined): boolean {
  if (!roots || roots.length === 0) {
    return true
  }
  const resolved = canonicalPath(cwd)
  if (resolved === undefined) {
    return false
  }
  return roots.some((root) => {
    const r = canonicalPath(root)
    return r !== undefined && (resolved === r || resolved.startsWith(r + sep))
  })
}

// A linked worktree whose top contains its own main (a `.git` file planted in a home directory) widens nothing; a
// nested repository or submodule inside a qualifying worktree still passes through it.
export function sessionCwdAllowed(cwd: string, roots: string[] | undefined): boolean {
  return cwdAllowed(cwd, roots) || linkedWorktreeRoot(cwd, (main) => cwdAllowed(main, roots)) !== undefined
}

// The realpath of the enclosing linked worktree's top whose main `admits` accepts, or undefined.
export function linkedWorktreeRoot(path: string, admits: (main: string) => boolean): string | undefined {
  let dir = isAbsolute(path) && !path.includes('\0') ? realpathOrUndefined(path) : undefined
  while (dir !== undefined) {
    if (hasDotGit(dir)) {
      const worktree = readWorktree(dir)
      if (worktree && !worktree.primary && !contained(worktree.root, worktree.main) && admits(worktree.main)) {
        return worktree.root
      }
    }
    const parent = dirname(dir)
    dir = parent === dir ? undefined : parent
  }
  return undefined
}

// Symlinks resolve through the deepest existing ancestor, so a link inside a root that points outside does not pass
// and a path that does not exist yet is still judged by where it would land. An entry that exists but does not resolve
// (a dangling link, a loop, no permission) has no landing place and matches no root.
function canonicalPath(path: string): string | undefined {
  const absolute = resolve(path)
  const rest: string[] = []
  let existing = absolute
  for (;;) {
    try {
      return join(realpathSync(existing), ...rest)
    } catch {
      if (entryExists(existing)) {
        return undefined
      }
      const parent = dirname(existing)
      if (parent === existing) {
        return absolute
      }
      rest.unshift(basename(existing))
      existing = parent
    }
  }
}

function entryExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}
