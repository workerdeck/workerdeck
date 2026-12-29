import { useState } from 'react'
import type { WorkerDeckClient } from '@workerdeck/client'
import { FACE_ANIMALS, FACE_SWATCHES, errorMessage, resolveAgentFace, type AgentFace, type FaceSwatch } from '@workerdeck/protocol'
import { Shuffle } from 'lucide-react'
import { FoldAvatar } from './FoldAvatar.tsx'
import { Button } from '../ui/Button.tsx'
import { Dialog, DialogBody, DialogContent, DialogHeader } from '../ui/Dialog.tsx'

export type AvatarDialogAgent = { id: string; name: string; face?: AgentFace; project: FaceSwatch }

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
  const [face, setFace] = useState(() => resolveAgentFace(agent.face, agent.id))
  const swatch = face.color ?? agent.project
  const reroll = () => {
    const animals = FACE_ANIMALS.filter((a) => a !== face.animal)
    setFace({
      v: 2,
      animal: animals[Math.floor(Math.random() * animals.length)]!,
      color: FACE_SWATCHES[Math.floor(Math.random() * FACE_SWATCHES.length)]!,
    })
  }
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const save = () => {
    setSaving(true)
    setError(undefined)
    void client
      .changeAgentAvatar(agent.id, { face })
      .then(() => {
        onChanged?.()
        onClose()
      })
      .catch((e: unknown) => {
        setSaving(false)
        setError(errorMessage(e, 'Could not change the avatar'))
      })
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-center gap-8">
        <FoldAvatar size={128} animal={face.animal} swatch={swatch} phase={agent.id} />
        <div className="flex flex-col gap-2">
          <span className="capitalize">
            {swatch} {face.animal}
          </span>
          <Button variant="outline" size="sm" onClick={reroll} disabled={saving}>
            <Shuffle />
            Reroll
          </Button>
        </div>
      </div>
      <fieldset disabled={saving}>
        <legend className="mb-2 text-body-sm">Animal</legend>
        <div className="grid grid-cols-7 gap-2">
          {FACE_ANIMALS.map((animal) => (
            <button
              type="button"
              key={animal}
              title={animal}
              aria-label={animal}
              aria-pressed={face.animal === animal}
              className="grid place-items-center rounded-md py-2 hover:bg-surface-hover aria-pressed:ring-2 aria-pressed:ring-accent"
              onClick={() => setFace({ ...face, animal })}
            >
              <FoldAvatar animal={animal} swatch={swatch} size={28} paused />
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset disabled={saving}>
        <legend className="mb-2 text-body-sm">Colour</legend>
        <div className="grid grid-cols-6 gap-2 sm:grid-cols-12">
          {FACE_SWATCHES.map((color) => (
            <button
              type="button"
              key={color}
              title={color}
              aria-label={color}
              aria-pressed={swatch === color}
              className="h-8 rounded-md aria-pressed:ring-2 aria-pressed:ring-accent aria-pressed:ring-offset-2 aria-pressed:ring-offset-bg"
              style={{ backgroundColor: `var(--sw-${color}-base)` }}
              onClick={() => setFace({ ...face, color })}
            />
          ))}
        </div>
      </fieldset>
      {error ? <p className="text-label text-danger">{error}</p> : null}
      <p className="text-label text-fg-4">The agent can also change its own with change_avatar.</p>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={saving} onClick={save}>
          Save
        </Button>
      </div>
    </div>
  )
}
