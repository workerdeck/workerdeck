import type { SessionWorktree } from '@workerdeck/protocol'
import { GitBranch } from 'lucide-react'
import { cn } from '../../lib/utils.ts'

export function worktreeChipTitle(worktree: SessionWorktree): string {
  return `Worktree ${worktree.name}${worktree.branch ? ` on ${worktree.branch}` : ', detached'}\n${worktree.root}`
}

export function WorktreeChip({ worktree, className }: { worktree: SessionWorktree | undefined; className?: string }) {
  if (!worktree || worktree.primary) {
    return null
  }
  return (
    <span
      data-slot="worktree-chip"
      title={worktreeChipTitle(worktree)}
      className={cn('inline-flex max-w-32 min-w-0 shrink-0 items-center gap-0.5 text-label leading-none text-fg-3', className)}
    >
      <GitBranch className="size-3 shrink-0" />
      <span className="truncate">{worktree.name}</span>
    </span>
  )
}
