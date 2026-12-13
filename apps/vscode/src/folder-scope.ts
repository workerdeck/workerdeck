import { projectFolderIn, type SessionInfo } from '@workerdeck/protocol'

export type AgentFolder = { folder: string; worktree?: string; reveal?: string }

function inside(folder: string, path: string): boolean {
  return path === folder || path.startsWith(`${folder.replace(/\/+$/, '')}/`)
}

export function agentFolder(cwd: string | undefined, info: Pick<SessionInfo, 'project' | 'worktree'> | undefined): AgentFolder | undefined {
  const project = info?.project?.root
  const worktree = info?.worktree
  const folder = project ? (worktree ? projectFolderIn(worktree.root, worktree.main, project) : project) : cwd
  if (!folder) {
    return undefined
  }
  const reveal = cwd && cwd !== folder && inside(folder, cwd) ? cwd : undefined
  return { folder, ...(worktree ? { worktree: worktree.root } : {}), ...(reveal ? { reveal } : {}) }
}
