import { useState } from 'react'
import type { WorktreeRemovePreflight, WorktreeRemoveRefusal, WorktreeEntry, WorktreeHome } from '@workerdeck/protocol'
import { GitBranch, Lock, RefreshCw, Trash2, Users, X } from 'lucide-react'
import { Button } from '../ui/Button.tsx'
import { Spinner } from '../ui/Spinner.tsx'
import { Tip } from '../ui/Tooltip.tsx'
import { cn } from '../../lib/utils.ts'

export const WORKTREE_REFUSAL_TEXT: Record<WorktreeRemoveRefusal, string> = {
  primary: 'the primary worktree is never removed',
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

export function worktreeKeepText(preflight: WorktreeRemovePreflight): string {
  const count = preflight.unmergedCommits
  const unmerged = count ? `, ${count} commit${count === 1 ? '' : 's'} not in the primary` : count === undefined ? ', merge state unknown' : ''
  return preflight.branch ? `Branch ${preflight.branch} is kept${unmerged}.` : 'Detached, no branch to keep.'
}

export type WorktreeRemoveStep =
  | { kind: 'checking'; path: string }
  | { kind: 'refused'; preflight: WorktreeRemovePreflight }
  | { kind: 'confirm'; preflight: WorktreeRemovePreflight }
  | { kind: 'removing'; path: string }
  | { kind: 'failed'; path: string; error: string }

export interface WorktreeListProps {
  worktrees: readonly WorktreeEntry[]
  step?: WorktreeRemoveStep
  onRemove?: (path: string) => void
  onConfirm?: (path: string) => void
  onCancel?: () => void
  onRefresh?: () => void
  selected?: string
  onSelect?: (path: string) => void
  className?: string
}

export function WorktreeList({ worktrees, step, onRemove, onConfirm, onCancel, onRefresh, selected, onSelect, className }: WorktreeListProps) {
  const stepPath = step ? ('preflight' in step ? step.preflight.path : step.path) : undefined
  const busy = step?.kind === 'checking' || step?.kind === 'removing'
  return (
    <ul data-slot="worktree-list" className={cn('flex flex-col', className)}>
      {worktrees.map((entry) => {
        const own = stepPath === entry.path ? step : undefined
        return (
          <li key={entry.path} className="flex flex-col">
            <div
              className={cn(
                'group/wt flex w-full items-center rounded-[4px] pr-1.5 text-micro',
                selected === entry.path ? 'bg-row-selected' : 'hover:bg-row-active',
              )}
            >
              <Tip
                content={<WorktreeTip entry={entry} />}
                render={
                  onSelect && !entry.prunable ? (
                    <button
                      type="button"
                      aria-pressed={selected === entry.path}
                      onClick={() => onSelect(entry.path)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-1 pr-1 pl-3.5 text-left outline-none"
                    />
                  ) : (
                    <div className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pr-1 pl-3.5" />
                  )
                }
              >
                <GitBranch className="size-[11px] shrink-0 text-fg-4" />
                <span className="min-w-0 shrink truncate text-fg-2">{entry.name}</span>
                <span className="min-w-0 flex-1 truncate text-fg-4">{entry.branch ?? entry.head?.slice(0, 7) ?? 'detached'}</span>
                <WorktreeGlyphs entry={entry} />
              </Tip>
              {!entry.primary && onRemove && !own ? (
                <button
                  type="button"
                  aria-label={`Remove ${entry.name}`}
                  title="Remove this worktree"
                  disabled={busy}
                  onClick={(event) => {
                    event.stopPropagation()
                    onRemove(entry.path)
                  }}
                  className="shrink-0 px-1 leading-none text-fg-4 opacity-0 outline-none group-hover/wt:opacity-100 hover:text-fg-1 focus-visible:opacity-100 pointer-coarse:opacity-100 disabled:opacity-0"
                >
                  <Trash2 className="size-3" />
                </button>
              ) : null}
              {entry.primary && onRefresh ? (
                <button
                  type="button"
                  aria-label="Reread worktrees"
                  title="Reread worktrees"
                  disabled={busy}
                  onClick={(event) => {
                    event.stopPropagation()
                    onRefresh()
                  }}
                  className="shrink-0 px-1 leading-none text-fg-4 opacity-0 outline-none group-hover/wt:opacity-100 hover:text-fg-1 focus-visible:opacity-100 pointer-coarse:opacity-100 disabled:opacity-0"
                >
                  <RefreshCw className="size-3" />
                </button>
              ) : null}
            </div>
            {own ? <RemoveStep step={own} onConfirm={onConfirm} onCancel={onCancel} /> : null}
          </li>
        )
      })}
    </ul>
  )
}

function WorktreeGlyphs({ entry }: { entry: WorktreeEntry }) {
  const upstream = entry.status?.upstream
  const residents = entry.homes.length + entry.shells.length
  return (
    <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
      {entry.status === undefined ? <span className="text-fg-4">?</span> : null}
      {entry.status?.dirty ? <span className="text-warning">●</span> : null}
      {entry.status?.untracked ? <span className="text-warning">+</span> : null}
      {upstream?.ahead ? <span className="text-fg-4">↑{upstream.ahead}</span> : null}
      {upstream?.behind ? <span className="text-fg-4">↓{upstream.behind}</span> : null}
      {entry.prunable ? <span className="text-danger">missing</span> : null}
      {entry.locked ? <Lock className="size-3 text-fg-4" /> : null}
      {residents ? (
        <span className="flex items-center gap-0.5 text-fg-4">
          <Users className="size-3" />
          {residents}
        </span>
      ) : null}
    </span>
  )
}

function WorktreeTip({ entry }: { entry: WorktreeEntry }) {
  const homes = worktreeHomesText(entry.homes, entry.shells.length)
  return (
    <div className="flex max-w-96 flex-col gap-0.5">
      <span className="text-fg-1">
        {entry.name}
        {entry.primary ? <span className="text-fg-4"> · primary</span> : null}
      </span>
      <span className="font-mono break-all text-fg-3">{entry.path}</span>
      <span>{worktreeStatusText(entry)}</span>
      {homes ? <span>{homes}</span> : null}
      {entry.locked ? <span>Locked{entry.locked.reason ? `: ${entry.locked.reason}` : ''}</span> : null}
    </div>
  )
}

function RemoveStep({ step, onConfirm, onCancel }: { step: WorktreeRemoveStep; onConfirm?: (path: string) => void; onCancel?: () => void }) {
  const line = 'flex items-start gap-1.5 py-0.5 pr-1.5 pl-7 text-micro'
  if (step.kind === 'checking' || step.kind === 'removing') {
    return (
      <div className={cn(line, 'text-fg-3')}>
        <Spinner className="size-[11px]" />
        {step.kind === 'checking' ? 'Checking…' : 'Removing…'}
      </div>
    )
  }
  const dismiss = (
    <button type="button" aria-label="Dismiss" title="Dismiss" onClick={onCancel} className="shrink-0 px-1 leading-none text-fg-4 outline-none hover:text-fg-1">
      <X className="size-3" />
    </button>
  )
  if (step.kind === 'failed') {
    return (
      <div className={cn(line, 'text-danger')}>
        <span className="min-w-0 flex-1 break-words">{step.error}</span>
        {dismiss}
      </div>
    )
  }
  const { preflight } = step
  if (step.kind === 'refused') {
    const reasons = preflight.refusals.map((refusal) => WORKTREE_REFUSAL_TEXT[refusal]).join('; ')
    return (
      <div className={cn(line, 'text-fg-3')}>
        <span className="min-w-0 flex-1">Not removed: {reasons}</span>
        {dismiss}
      </div>
    )
  }
  return <RemoveConfirm key={preflight.path} preflight={preflight} onConfirm={onConfirm} onCancel={onCancel} />
}

function RemoveConfirm({
  preflight,
  onConfirm,
  onCancel,
}: {
  preflight: WorktreeRemovePreflight
  onConfirm?: (path: string) => void
  onCancel?: () => void
}) {
  const [listed, setListed] = useState(false)
  const ignored = preflight.ignored
  const keep = worktreeKeepText(preflight)
  return (
    <div className="flex flex-col gap-0.5 py-0.5 pr-1.5 pl-7 text-micro text-fg-3">
      <span>
        {ignored.length ? (
          <button
            type="button"
            aria-expanded={listed}
            onClick={() => setListed(!listed)}
            className="underline decoration-dotted underline-offset-2 outline-none hover:text-fg-1 focus-visible:text-fg-1"
          >
            {ignored.length} ignored {ignored.length === 1 ? 'path' : 'paths'} deleted.
          </button>
        ) : (
          'Nothing ignored to delete.'
        )}{' '}
        {keep} Agents on other gateways are not shown.
      </span>
      {listed ? (
        <ul className="max-h-40 overflow-y-auto font-mono text-fg-4">
          {ignored.map((path) => (
            <li key={path}>{path}</li>
          ))}
        </ul>
      ) : null}
      <span className="flex justify-end gap-1">
        <Button variant="destructive" size="xs" onClick={() => onConfirm?.(preflight.path)}>
          Remove
        </Button>
        <Button variant="ghost" size="xs" onClick={onCancel}>
          Cancel
        </Button>
      </span>
    </div>
  )
}
