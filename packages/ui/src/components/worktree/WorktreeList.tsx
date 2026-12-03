import type { WorktreeArchivePreflight, WorktreeArchiveRefusal, WorktreeEntry, WorktreeHome } from '@workerdeck/protocol'
import { Archive, GitBranch, Lock } from 'lucide-react'
import { Button } from '../ui/Button.tsx'
import { cn } from '../../lib/utils.ts'

export const WORKTREE_REFUSAL_TEXT: Record<WorktreeArchiveRefusal, string> = {
  primary: 'the primary worktree is never archived',
  dirty: 'it has uncommitted changes',
  untracked: 'it has untracked files',
  'unreferenced-head': 'its HEAD is on no branch or tag, so its commits would be lost',
  unreadable: 'git could not read its state',
  home: 'an agent or session lives there',
  'running-shell': 'a shell is running there',
  locked: 'git has it locked',
  prunable: 'its directory is gone; prune it with git',
}

export function worktreeStatusText(entry: WorktreeEntry): string {
  const parts: string[] = []
  if (!entry.status) {
    parts.push('status unknown')
  } else {
    if (entry.status.dirty) {
      parts.push('uncommitted changes')
    }
    if (entry.status.untracked) {
      parts.push('untracked files')
    }
    if (!entry.status.dirty && !entry.status.untracked) {
      parts.push('clean')
    }
    const upstream = entry.status.upstream
    if (upstream && (upstream.ahead || upstream.behind)) {
      parts.push(`${upstream.ahead} ahead, ${upstream.behind} behind`)
    }
  }
  if (!entry.primary && entry.inPrimary !== undefined) {
    parts.push(entry.inPrimary ? 'in primary' : 'not in primary')
  }
  if (entry.prunable) {
    parts.push('directory missing')
  }
  return parts.join(' · ')
}

export function worktreeHomesText(homes: readonly WorktreeHome[], shells: number): string | undefined {
  const names = homes.map((home) => {
    const name = home.agent?.name ?? home.title ?? 'unnamed session'
    return home.state === 'live' ? name : `${name} (${home.state})`
  })
  const parts = names.length ? [names.join(', ')] : []
  if (shells) {
    parts.push(`${shells} shell${shells === 1 ? '' : 's'}`)
  }
  return parts.length ? parts.join(' · ') : undefined
}

export function worktreeKeepText(preflight: WorktreeArchivePreflight): string {
  const count = preflight.unmergedCommits
  const unmerged = count ? `, ${count} commit${count === 1 ? '' : 's'} not in the primary` : count === undefined ? ', merge state unknown' : ''
  return preflight.branch ? `Branch ${preflight.branch} is kept${unmerged}.` : 'Detached, no branch to keep.'
}

export type WorktreeArchiveStep =
  | { kind: 'checking'; path: string }
  | { kind: 'refused'; preflight: WorktreeArchivePreflight }
  | { kind: 'confirm'; preflight: WorktreeArchivePreflight }
  | { kind: 'archiving'; path: string }
  | { kind: 'failed'; path: string; error: string }

export interface WorktreeListProps {
  worktrees: readonly WorktreeEntry[]
  step?: WorktreeArchiveStep
  onArchive?: (path: string) => void
  onConfirm?: (path: string) => void
  onCancel?: () => void
  className?: string
}

export function WorktreeList({ worktrees, step, onArchive, onConfirm, onCancel, className }: WorktreeListProps) {
  return (
    <ul data-slot="worktree-list" className={cn('flex flex-col divide-y divide-border', className)}>
      {worktrees.map((entry) => {
        const stepPath = step ? ('preflight' in step ? step.preflight.path : step.path) : undefined
        const own = stepPath === entry.path ? step : undefined
        const busy = step?.kind === 'checking' || step?.kind === 'archiving'
        const homes = worktreeHomesText(entry.homes, entry.shells.length)
        return (
          <li key={entry.path} className="flex flex-col gap-1 py-2">
            <div className="flex items-center gap-2">
              <GitBranch className="size-3.5 shrink-0 text-fg-3" />
              <span className="font-medium">{entry.name}</span>
              <span className="truncate text-label text-fg-3">{entry.branch ?? 'detached'}</span>
              {entry.primary ? <span className="text-label text-fg-4">primary</span> : null}
              {entry.locked ? (
                <span title={entry.locked.reason ?? 'locked'} className="flex text-fg-4">
                  <Lock className="size-3" />
                </span>
              ) : null}
              <span className="flex-1" />
              {!entry.primary && onArchive && !own ? (
                <Button variant="ghost" size="xs" title="Archive this worktree" disabled={busy} onClick={() => onArchive(entry.path)}>
                  <Archive />
                  Archive
                </Button>
              ) : null}
            </div>
            <div className="truncate text-label text-fg-4" title={entry.path}>
              {entry.path}
            </div>
            <div className="text-label text-fg-3">
              {worktreeStatusText(entry)}
              {homes ? ` · ${homes}` : null}
            </div>
            {own ? <ArchiveStep step={own} onConfirm={onConfirm} onCancel={onCancel} /> : null}
          </li>
        )
      })}
    </ul>
  )
}

function ArchiveStep({ step, onConfirm, onCancel }: { step: WorktreeArchiveStep; onConfirm?: (path: string) => void; onCancel?: () => void }) {
  if (step.kind === 'checking' || step.kind === 'archiving') {
    return <div className="text-label text-fg-3">{step.kind === 'checking' ? 'Checking…' : 'Archiving…'}</div>
  }
  const cancel = (
    <Button variant="ghost" size="xs" onClick={onCancel}>
      {step.kind === 'confirm' ? 'Cancel' : 'Dismiss'}
    </Button>
  )
  if (step.kind === 'failed') {
    return (
      <div className="flex items-center gap-2 rounded-md bg-danger-bg px-2 py-1.5 text-label text-danger">
        <span className="flex-1">{step.error}</span>
        {cancel}
      </div>
    )
  }
  const { preflight } = step
  if (step.kind === 'refused') {
    return (
      <div className="flex flex-col gap-1 rounded-md bg-surface px-2 py-1.5 text-label">
        <span className="text-fg-2">Not archived:</span>
        <ul className="list-disc pl-4 text-fg-3">
          {preflight.refusals.map((refusal) => (
            <li key={refusal}>{WORKTREE_REFUSAL_TEXT[refusal]}</li>
          ))}
        </ul>
        <div>{cancel}</div>
      </div>
    )
  }
  const ignored = preflight.ignored
  return (
    <div className="flex flex-col gap-1 rounded-md bg-surface px-2 py-1.5 text-label text-fg-3">
      {ignored.length ? (
        <div>
          <span className="text-fg-2">
            {ignored.length} ignored {ignored.length === 1 ? 'path' : 'paths'} will be deleted:
          </span>
          <ul className="max-h-40 overflow-y-auto pl-4 font-mono">
            {ignored.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div>{worktreeKeepText(preflight)}</div>
      <div>Agents on other gateways are not shown.</div>
      <div className="flex gap-1">
        <Button variant="destructive" size="xs" onClick={() => onConfirm?.(preflight.path)}>
          <Archive />
          Archive
        </Button>
        {cancel}
      </div>
    </div>
  )
}
