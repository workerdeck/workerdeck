import type { AgentRef } from './agents.ts'

export type SessionWorktree = {
  root: string
  main: string
  name: string
  primary: boolean
  branch?: string
}

export type WorktreeHome = { state: 'live' | 'dormant'; sessionId?: string; agent?: AgentRef; title?: string }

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

export type WorktreeRemoveRefusal =
  | 'primary'
  | 'dirty'
  | 'untracked'
  | 'unreferenced-head'
  | 'unreadable'
  | 'home'
  | 'running-shell'
  | 'locked'
  | 'prunable'

export type WorktreeRemovePreflight = {
  path: string
  refusals: WorktreeRemoveRefusal[]
  ignored: string[]
  branch?: string
  unmergedCommits?: number
}

export type WorktreeRemoveRequest = { project: string; path: string }


function trimSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, '') : path
}

// The project's folder inside another checkout of its repository: a project in a monorepo subfolder keeps that subfolder.
export function projectFolderIn(worktreeRoot: string, main: string, projectRoot: string): string {
  const base = trimSlash(main)
  const project = trimSlash(projectRoot)
  if (project === base) {
    return trimSlash(worktreeRoot)
  }
  return project.startsWith(`${base}/`) ? `${trimSlash(worktreeRoot)}${project.slice(base.length)}` : project
}
