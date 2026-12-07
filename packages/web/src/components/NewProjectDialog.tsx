import { useEffect, useState } from 'react'
import { errorMessage, FOLDER_MISSING_CODE, PROJECT_NAME_MAX, type ProjectIdentity, type SessionInfo } from '@workerdeck/protocol'
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  Input,
  PROJECT_GLYPHS,
  ProjectIcon,
  Select,
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectTrigger,
  SelectValue,
  Spinner,
  toast,
} from '@workerdeck/ui'
import type { WorkerDeckClient } from '@workerdeck/client'
import { FolderPlus } from 'lucide-react'
import { FolderField, rememberFolder } from '@/components/RunForm.tsx'
import { clientFor } from '@/lib/hosts.ts'

const NO_GLYPH = 'none'
const IDENTITY_DEBOUNCE_MS = 300

export type GatewayOption = { id: string; name: string }

type GatewayChoice = { id: string; options: GatewayOption[]; onChange: (hostId: string) => void }

export interface NewProjectDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  hostId: string | undefined
  sessions: SessionInfo[]
  gateways: GatewayOption[]
  onGatewayChange: (hostId: string) => void
  onCreated: () => void
}

// A project only: agents come later, from its heading's `+`.
export function NewProjectDialog({ open, onOpenChange, hostId, sessions, gateways, onGatewayChange, onCreated }: NewProjectDialogProps) {
  const selected = hostId ?? gateways[0]?.id
  const choice = gateways.length > 1 && selected ? { id: selected, options: gateways, onChange: onGatewayChange } : undefined
  const single = gateways.length === 1 ? gateways[0]!.name : undefined
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md">
        <DialogHeader
          title={single ? `New project on ${single}` : 'New project'}
          description="Pick a folder on a gateway and optionally name it. Add agents from the project's heading."
        />
        <DialogBody>
          {selected ? (
            <NewProjectForm
              key={selected}
              hostId={selected}
              sessions={sessions}
              gateway={choice}
              onCreated={onCreated}
              onCancel={() => onOpenChange(false)}
            />
          ) : (
            <p className="text-body-sm text-fg-3">Add a gateway first.</p>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}

function NewProjectForm({
  hostId,
  sessions,
  gateway: gatewayChoice,
  onCreated,
  onCancel,
}: {
  hostId: string
  sessions: SessionInfo[]
  gateway?: GatewayChoice
  onCreated: () => void
  onCancel: () => void
}) {
  const gateway = clientFor(hostId)
  const [folder, setFolder] = useState('')
  const [name, setName] = useState('')
  const [glyph, setGlyph] = useState(NO_GLYPH)
  const [creating, setCreating] = useState(false)
  const dir = normalizeDir(folder.trim())
  const identity = useProjectIdentity(gateway, dir)
  const blocked =
    !dir.startsWith('/') ||
    identity.status === 'loading' ||
    identity.status === 'missing' ||
    (identity.status !== 'none' && identity.dir !== dir)
  const existing = identity.status === 'ready' ? identity.identity.project : undefined

  const create = async () => {
    if (!gateway || blocked) {
      return
    }
    setCreating(true)
    try {
      const fresh = existing ? {} : { ...(name.trim() ? { name: name.trim() } : {}), ...(glyph === NO_GLYPH ? {} : { glyph }) }
      const { project, created } = await gateway.createProject({ dir, ...fresh })
      rememberFolder(dir)
      if (!created) {
        toast(`${dir} belongs to the project ${project.name}, which is now listed.`)
      }
      onCreated()
    } catch (e) {
      const { code, status } = e as { code?: string; status?: number }
      toast.error(
        status === 404 && code !== FOLDER_MISSING_CODE
          ? 'This gateway cannot create projects; update it.'
          : errorMessage(e, 'Could not create the project'),
      )
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {gatewayChoice ? <GatewayField choice={gatewayChoice} /> : null}
      <FolderField hostId={hostId} sessions={sessions} value={folder} onChange={setFolder} label="Folder" />
      <ProjectFields identity={identity} name={name} onName={setName} glyph={glyph} onGlyph={setGlyph} />
      <div className="mt-1 flex items-center justify-end gap-2 border-t border-border pt-3">
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button onClick={() => void create()} disabled={creating || blocked}>
          {creating ? <Spinner className="size-3.5 text-current" /> : <FolderPlus className="size-4" />}
          {existing ? `List ${existing.name}` : 'Create project'}
        </Button>
      </div>
    </div>
  )
}

type IdentityState =
  | { status: 'none' }
  | { status: 'loading'; dir: string }
  | { status: 'ready'; dir: string; identity: ProjectIdentity }
  | { status: 'missing'; dir: string }
  | { status: 'unavailable'; dir: string }
  | { status: 'unsupported'; dir: string }

// A bare 404 is a gateway without the route or a non-operator caller (operator-only routes answer the same 404).
function identityFailure(error: unknown): 'missing' | 'unsupported' | 'unavailable' {
  const { code, status } = error as { code?: string; status?: number }
  return code === FOLDER_MISSING_CODE ? 'missing' : status === 404 ? 'unsupported' : 'unavailable'
}

function normalizeDir(dir: string): string {
  return dir.length > 1 ? dir.replace(/\/+$/, '') || '/' : dir
}

function useProjectIdentity(gateway: WorkerDeckClient | undefined, dir: string): IdentityState {
  const [state, setState] = useState<IdentityState>({ status: 'none' })
  useEffect(() => {
    if (!gateway || !dir.startsWith('/')) {
      setState({ status: 'none' })
      return
    }
    setState({ status: 'loading', dir })
    let live = true
    const timer = setTimeout(() => {
      gateway
        .projectIdentity(dir)
        .then((identity) => {
          if (live) {
            setState({ status: 'ready', dir, identity })
          }
        })
        // Only the route's own folder-missing refusal blocks Create; any other failure (outside the roots, a gateway without
        // the route, a non-operator 404) leaves creating the agent to report it.
        .catch((error: unknown) => {
          if (live) {
            setState({ status: identityFailure(error), dir })
          }
        })
    }, IDENTITY_DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [gateway, dir])
  return state
}

function GatewayField({ choice }: { choice: GatewayChoice }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-label font-medium text-fg-3">Gateway</span>
      <Select
        items={choice.options.map((option) => ({ value: option.id, label: option.name }))}
        value={choice.id}
        onValueChange={(value) => choice.onChange(String(value))}
      >
        <SelectTrigger className="w-fit min-w-44">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {choice.options.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              <SelectItemText>{option.name}</SelectItemText>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  )
}

function ProjectFields({
  identity,
  name,
  onName,
  glyph,
  onGlyph,
}: {
  identity: IdentityState
  name: string
  onName: (name: string) => void
  glyph: string
  onGlyph: (glyph: string) => void
}) {
  if (identity.status === 'missing') {
    return <p className="text-body-sm text-fg-3">This folder does not exist. Create it first, then pick it here.</p>
  }
  if (identity.status === 'unsupported') {
    return <p className="text-body-sm text-fg-4">Project names are unavailable on this gateway.</p>
  }
  if (identity.status !== 'ready') {
    return null
  }
  const { project, marker } = identity.identity
  if (project) {
    return (
      <p className="flex items-center gap-1.5 text-body-sm text-fg-3">
        <ProjectIcon icon={project.icon} name={project.name} className="size-3.5" />
        Belongs to the project <span className="font-medium text-fg-2">{project.name}</span>
      </p>
    )
  }
  if (marker) {
    return <p className="text-body-sm text-fg-3">This folder has a project file that cannot be read.</p>
  }
  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="flex min-w-48 flex-1 flex-col gap-1">
        <span className="text-label font-medium text-fg-3">Name (saved as .workerdeck.json; empty uses the folder name)</span>
        <Input value={name} onChange={(e) => onName(e.target.value)} maxLength={PROJECT_NAME_MAX} spellCheck={false} />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-label font-medium text-fg-3">Icon</span>
        <Select
          items={[{ value: NO_GLYPH, label: 'None' }, ...PROJECT_GLYPHS.map((value) => ({ value, label: value }))]}
          value={glyph}
          onValueChange={(value) => onGlyph(String(value))}
        >
          <SelectTrigger className="min-w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_GLYPH}>
              <SelectItemText>None</SelectItemText>
            </SelectItem>
            {PROJECT_GLYPHS.map((value) => (
              <SelectItem key={value} value={value}>
                <ProjectIcon icon={{ type: 'glyph', name: value }} className="size-3.5" />
                <SelectItemText>{value}</SelectItemText>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </label>
    </div>
  )
}
