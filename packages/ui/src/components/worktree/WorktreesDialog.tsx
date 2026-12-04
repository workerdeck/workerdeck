import { errorMessage } from '@workerdeck/protocol'
import type { WorktreeArchivePreflight, WorktreeInventory } from '@workerdeck/protocol'
import { RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '../ui/Button.tsx'
import { Dialog, DialogBody, DialogContent, DialogHeader } from '../ui/Dialog.tsx'
import { Spinner } from '../ui/Spinner.tsx'
import { WorktreeList, type WorktreeArchiveStep } from './WorktreeList.tsx'

export interface WorktreeSource {
  worktrees(project: string): Promise<WorktreeInventory>
  worktreeArchivePreflight(project: string, path: string): Promise<WorktreeArchivePreflight>
  archiveWorktree(project: string, path: string): Promise<WorktreeArchivePreflight | undefined>
}

export interface WorktreesDialogProps {
  source: WorktreeSource
  project: string
  label: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function WorktreesDialog({ source, project, label, open, onOpenChange }: WorktreesDialogProps) {
  const [inventory, setInventory] = useState<WorktreeInventory>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [step, setStep] = useState<WorktreeArchiveStep>()

  const load = useCallback(async () => {
    setLoading(true)
    setError(undefined)
    try {
      setInventory(await source.worktrees(project))
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [source, project])

  useEffect(() => {
    if (open) {
      setStep(undefined)
      void load()
    }
  }, [open, load])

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

  const others = inventory ? inventory.worktrees.filter((entry) => !entry.primary).length : 0

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader
          title={`Worktrees · ${label}`}
          description={inventory?.main ?? project}
          actions={
            <Button variant="ghost" size="xs" title="Refresh" disabled={loading} onClick={() => void load()}>
              <RefreshCw className="size-3.5" />
            </Button>
          }
        />
        <DialogBody className="flex flex-col gap-2">
          {error ? <div className="text-label text-danger">{error}</div> : null}
          {!inventory && loading ? <Spinner /> : null}
          {inventory ? (
            <WorktreeList
              worktrees={inventory.worktrees}
              step={step}
              onArchive={(path) => void archive(path)}
              onConfirm={(path) => void confirm(path)}
              onCancel={() => setStep(undefined)}
            />
          ) : null}
          {inventory && others === 0 ? <div className="text-label text-fg-4">No other worktrees.</div> : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}
