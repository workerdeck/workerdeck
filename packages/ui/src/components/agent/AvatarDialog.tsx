import { useRef, useState } from 'react'
import type { WorkerDeckClient } from '@workerdeck/client'
import { FACE_ANIMALS, FACE_SWATCHES, errorMessage, resolveAgentFace, type AgentFace } from '@workerdeck/protocol'
import { supportsAvatarChanges, type AvatarDialogAgent } from '../../lib/avatar-picker.ts'
import { Shuffle } from 'lucide-react'
import { FoldAvatar } from './FoldAvatar.tsx'
import { Button } from '../ui/Button.tsx'
import { Dialog, DialogBody, DialogContent, DialogHeader } from '../ui/Dialog.tsx'

export type { AvatarDialogAgent } from '../../lib/avatar-picker.ts'

export interface AvatarDialogProps {
  client: WorkerDeckClient | undefined
  // Open while set.
  agent: AvatarDialogAgent | undefined
  onClose: () => void
  onChanged?: () => void
}

export function AvatarDialog({ client, agent, onClose, onChanged }: AvatarDialogProps) {
  return (
    <Dialog open={agent !== undefined && client !== undefined} onOpenChange={(next) => !next && onClose()}>
      <DialogContent size="md">
        <DialogHeader title={`Avatar for ${agent?.name ?? 'agent'}`} />
        <DialogBody>
          {agent && client ? <FaceEditor key={agent.id} client={client} agent={agent} onClose={onClose} onChanged={onChanged} /> : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}

interface FaceEditorProps {
  client: WorkerDeckClient
  agent: AvatarDialogAgent
  onClose: () => void
  onChanged?: () => void
}

function FaceEditor({ client, agent, onClose, onChanged }: FaceEditorProps) {
  const editor = useRef<HTMLDivElement>(null)
  const current = resolveAgentFace(agent.face, agent.id)
  const [choice, setChoice] = useState<Partial<Pick<AgentFace, 'animal' | 'color'>>>({})
  const animal = choice.animal ?? current.animal
  const originalColor = current.color ?? agent.project
  const swatch = choice.color ?? originalColor
  const reroll = () => {
    const animals = FACE_ANIMALS.filter((a) => a !== animal)
    setChoice({
      animal: animals[Math.floor(Math.random() * animals.length)]!,
      color: FACE_SWATCHES[Math.floor(Math.random() * FACE_SWATCHES.length)]!,
    })
  }
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const supported = supportsAvatarChanges(agent.face)
  const disabled = saving || !supported
  const save = () => {
    if (disabled) {
      return
    }
    const change = {
      ...(animal !== current.animal ? { animal } : {}),
      ...(swatch !== originalColor ? { color: swatch } : {}),
    }
    if (!change.animal && !change.color) {
      onClose()
      return
    }
    setSaving(true)
    setError(undefined)
    void client
      .changeAgentAvatar(agent.id, change)
      .then(() => {
        if (!editor.current) {
          return
        }
        onChanged?.()
        onClose()
      })
      .catch((e: unknown) => {
        if (!editor.current) {
          return
        }
        setSaving(false)
        setError(errorMessage(e, 'Could not change the avatar'))
      })
  }

  return (
    <div ref={editor} className="@container flex flex-col gap-4">
      {!supported && (
        <p role="status" className="text-body-sm text-fg-1">
          Update this gateway to change the avatar.
        </p>
      )}
      <div className="flex flex-col items-center justify-center gap-3 overflow-clip @[280px]:flex-row @[280px]:gap-8">
        <FoldAvatar size={128} animal={animal} swatch={swatch} phase={agent.id} />
        <div className="flex flex-col gap-2">
          <span role="status" aria-atomic="true" className="text-center capitalize">
            {swatch} {animal}
          </span>
          <Button variant="outline" size="sm" onClick={reroll} disabled={disabled}>
            <Shuffle />
            Reroll
          </Button>
        </div>
      </div>
      <fieldset disabled={disabled}>
        <legend className="mb-2 text-body-sm">Animal</legend>
        <div className="grid grid-cols-4 gap-2 @[252px]:grid-cols-7">
          {FACE_ANIMALS.map((species) => (
            <button
              type="button"
              key={species}
              title={species}
              aria-label={species}
              aria-pressed={animal === species}
              className="grid place-items-center overflow-hidden rounded-md py-2 hover:bg-surface-hover aria-pressed:ring-2 aria-pressed:ring-accent"
              onClick={() => setChoice({ ...choice, animal: species === current.animal ? undefined : species })}
            >
              <FoldAvatar animal={species} swatch={swatch} size={28} paused />
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset disabled={disabled}>
        <legend className="mb-2 text-body-sm">Colour</legend>
        <div className="grid grid-cols-6 gap-2 @[380px]:grid-cols-12">
          {FACE_SWATCHES.map((color) => (
            <button
              type="button"
              key={color}
              title={color}
              aria-label={color}
              aria-pressed={swatch === color}
              className="h-8 rounded-md aria-pressed:ring-2 aria-pressed:ring-accent aria-pressed:ring-offset-2 aria-pressed:ring-offset-bg"
              style={{ backgroundColor: `var(--sw-${color}-base)` }}
              onClick={() => setChoice({ ...choice, color: color === originalColor ? undefined : color })}
            />
          ))}
        </div>
      </fieldset>
      {error ? (
        <p role="alert" className="text-label text-danger">
          {error}
        </p>
      ) : null}
      {supported ? <p className="text-label text-fg-4">The agent can also change its own with change_avatar.</p> : null}
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={disabled} onClick={save}>
          Save
        </Button>
      </div>
    </div>
  )
}
