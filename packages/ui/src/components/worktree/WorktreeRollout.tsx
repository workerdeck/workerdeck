import { errorMessage, projectFolderIn } from '@workerdeck/protocol'
import type { WorktreeRemovePreflight, WorktreeInventory } from '@workerdeck/protocol'
import { useCallback, useEffect, useState } from 'react'
import { Spinner } from '../ui/Spinner.tsx'
import { WorktreeList, type WorktreeRemoveStep } from './WorktreeList.tsx'

export interface WorktreeSource {
  worktrees(project: string): Promise<WorktreeInventory>
  worktreeRemovePreflight(project: string, path: string): Promise<WorktreeRemovePreflight>
  removeWorktree(project: string, path: string): Promise<WorktreeRemovePreflight | undefined>
}

export interface WorktreeRolloutProps {
  source: WorktreeSource
  project: string
  selected?: string
  onSelect?: (worktree: string, folder: string) => void
  className?: string
}

export function WorktreeRollout({ source, project, selected, onSelect, className }: WorktreeRolloutProps) {
  const [inventory, setInventory] = useState<WorktreeInventory>()
  const [error, setError] = useState<string>()
  const [step, setStep] = useState<WorktreeRemoveStep>()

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

  const remove = async (path: string) => {
    setStep({ kind: 'checking', path })
    try {
      const preflight = await source.worktreeRemovePreflight(project, path)
      setStep({ kind: preflight.refusals.length ? 'refused' : 'confirm', preflight })
      if (preflight.refusals.length) {
        await load()
      }
    } catch (err) {
      setStep({ kind: 'failed', path, error: errorMessage(err) })
    }
  }

  const confirm = async (path: string) => {
    setStep({ kind: 'removing', path })
    try {
      const refused = await source.removeWorktree(project, path)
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
          onRemove={(path) => void remove(path)}
          onConfirm={(path) => void confirm(path)}
          onCancel={() => setStep(undefined)}
          onRefresh={() => void load()}
          selected={selected}
          onSelect={onSelect && ((path) => onSelect(path, projectFolderIn(path, inventory.main, project)))}
        />
      ) : null}
    </div>
  )
}
