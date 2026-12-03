import type { AgentRef } from './agents.ts'

export type SessionWorktree = {
  root: string
  main: string
  name: string
  primary: boolean
  branch?: string
}

export type WorktreeHome = { state: 'live' | 'dormant' | 'archived'; sessionId?: string; agent?: AgentRef; title?: string }

export type WorktreeShell = { id: string; sessionId: string; label: string; cwd: string }

export type WorktreeStatus = { dirty: boolean; untracked: boolean; upstream?: { ahead: number; behind: number } }

export type WorktreeEntry = {
  path: string
  name: string
  primary: boolean
  branch?: string
  head?: string
  locked?: { reason?: string }
  prunable?: boolean
  status?: WorktreeStatus
  inPrimary?: boolean
  homes: WorktreeHome[]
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
  | 'unreadable'
  | 'home'
  | 'running-shell'
  | 'locked'
  | 'prunable'

export type WorktreeArchivePreflight = {
  path: string
  refusals: WorktreeArchiveRefusal[]
  ignored: string[]
  branch?: string
  unmergedCommits?: number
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
