import type { AgentRef } from './agents.ts'

export type SessionWorktree = {
  root: string
  main: string
  name: string
  primary: boolean
  branch?: string
}

export type WorktreeHomeAgent = AgentRef & { state: 'live' | 'dormant' | 'archived'; sessionId?: string }

export type WorktreeShell = { id: string; sessionId: string; label: string; cwd: string }

export type WorktreeEntry = {
  path: string
  name: string
  primary: boolean
  branch?: string
  head?: string
  locked?: { reason?: string }
  prunable?: boolean
  dirty: boolean
  untracked: boolean
  upstream?: { ahead: number; behind: number }
  inPrimary: boolean
  homeAgents: WorktreeHomeAgent[]
  shells: WorktreeShell[]
}

export type WorktreeInventory = {
  project: string
  main: string
  worktrees: WorktreeEntry[]
}

export type WorktreeArchiveRefusal =
  | 'primary'
  | 'dirty'
  | 'untracked'
  | 'unreferenced-head'
  | 'home-agent'
  | 'running-shell'
  | 'locked'
  | 'prunable'

export type WorktreeArchivePreflight = {
  path: string
  refusals: WorktreeArchiveRefusal[]
  ignored: string[]
  branch?: string
  unmergedCommits: number
}

export type WorktreeArchiveRequest = { project: string; path: string }

export const WORKTREES_ROUTE = '/worktrees'
export const WORKTREES_ARCHIVE_ROUTE = '/worktrees/archive'

export function worktreesQuery(project: string): string {
  return `?project=${encodeURIComponent(project)}`
}

export function worktreeArchiveQuery(project: string, path: string): string {
  return `?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}`
}

export function worktreeProjectBase(projectRoot: string, worktree: SessionWorktree | undefined): string {
  if (!worktree || worktree.primary) {
    return projectRoot
  }
  const main = trimSlash(worktree.main)
  const root = trimSlash(projectRoot)
  if (root === main) {
    return worktree.root
  }
  return root.startsWith(`${main}/`) ? `${trimSlash(worktree.root)}${root.slice(main.length)}` : projectRoot
}

function trimSlash(path: string): string {
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
}
