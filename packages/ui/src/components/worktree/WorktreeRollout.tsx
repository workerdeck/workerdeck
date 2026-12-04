import { errorMessage } from '@workerdeck/protocol'
import type { WorktreeArchivePreflight, WorktreeInventory } from '@workerdeck/protocol'
import { useCallback, useEffect, useState } from 'react'
import { Spinner } from '../ui/Spinner.tsx'
import { WorktreeList, type WorktreeArchiveStep } from './WorktreeList.tsx'

export interface WorktreeSource {
  worktrees(project: string): Promise<WorktreeInventory>
  worktreeArchivePreflight(project: string, path: string): Promise<WorktreeArchivePreflight>
  archiveWorktree(project: string, path: string): Promise<WorktreeArchivePreflight | undefined>
}

export interface WorktreeRolloutProps {
  source: WorktreeSource
  project: string
  className?: string
}

export function WorktreeRollout({ source, project, className }: WorktreeRolloutProps) {
  const [inventory, setInventory] = useState<WorktreeInventory>()
  const [error, setError] = useState<string>()
  const [step, setStep] = useState<WorktreeArchiveStep>()

  const load = useCallback(async () => {
    setError(undefined)
    try {
      setInventory(await source.worktrees(project))
    } catch (err) {
      setError(errorMessage(err))
    }
  }, [source, project])

  useEffect(() => {
    setStep(undefined)
    void load()
  }, [load])

  const archive = async (path: string) => {
    setStep({ kind: 'checking', path })
    try {
      const preflight = await source.worktreeArchivePreflight(project, path)
      setStep({ kind: preflight.refusals.length ? 'refused' : 'confirm', preflight })
      if (preflight.refusals.length) {
        await load()
      }
    } catch (err) {
      setStep({ kind: 'failed', path, error: errorMessage(err) })
    }
  }

  const confirm = async (path: string) => {
    setStep({ kind: 'archiving', path })
    try {
      const refused = await source.archiveWorktree(project, path)
      setStep(refused ? { kind: 'refused', preflight: refused } : undefined)
      await load()
    } catch (err) {
      setStep({ kind: 'failed', path, error: errorMessage(err) })
    }
  }

  return (
    <div data-slot="worktree-rollout" className={className}>
      {error ? <div className="py-1 pr-1.5 pl-3.5 text-micro text-danger">{error}</div> : null}
      {!inventory && !error ? (
        <div className="flex items-center gap-1.5 py-1 pl-3.5 text-micro text-fg-4">
          <Spinner className="size-[11px]" />
          Reading worktrees…
        </div>
      ) : null}
      {inventory ? (
        <WorktreeList
          worktrees={inventory.worktrees}
          step={step}
          onArchive={(path) => void archive(path)}
          onConfirm={(path) => void confirm(path)}
          onCancel={() => setStep(undefined)}
          onRefresh={() => void load()}
        />
      ) : null}
      {inventory && inventory.worktrees.every((entry) => entry.primary) ? (
        <div className="py-1 pl-3.5 text-micro text-fg-4">No other worktrees.</div>
      ) : null}
    </div>
  )
}
