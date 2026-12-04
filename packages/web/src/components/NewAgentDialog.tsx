import { useEffect, useState } from 'react'
import {
  AGENT_SLEEP_AFTER_MS_DEFAULT,
  errorMessage,
  FOLDER_MISSING_CODE,
  newAgentOwner,
  newAgentSharing,
  PROJECT_NAME_MAX,
  type GatewayAgentDefaults,
  type ProjectIdentity,
  type SessionInfo,
  type SessionRow,
  type Sharing,
} from '@workerdeck/protocol'
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  Input,
  PermissionModeSelect,
  PROJECT_GLYPHS,
  ProjectIcon,
  Select,
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectTrigger,
  SelectValue,
  Spinner,
  Textarea,
  toast,
} from '@workerdeck/ui'
import type { WorkerDeckClient } from '@workerdeck/client'
import { FolderPlus, UserPlus } from 'lucide-react'
import { ModelPicker } from '@/components/ModelPicker.tsx'
import { ProfileSelect } from '@/components/ProfileSelect.tsx'
import { CwdField, EffortField, useRunForm, type RunTarget } from '@/components/RunForm.tsx'
import { client } from '@/lib/client.ts'
import { clientFor } from '@/lib/hosts.ts'

const NO_TEAM = 'none'
const NO_GLYPH = 'none'
const IDENTITY_DEBOUNCE_MS = 300
const SLEEP_MINUTES = AGENT_SLEEP_AFTER_MS_DEFAULT / 60_000
const SHARING_ITEMS = [
  { value: 'private', label: 'Private' },
  { value: 'shared', label: 'Shared' },
]

export interface NewAgentDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  sessions: SessionInfo[]
  leads: SessionRow[]
  agentDefaults?: GatewayAgentDefaults
  target?: RunTarget
  gatewayName?: string
  gateways?: GatewayOption[]
  onGatewayChange?: (hostId: string) => void
  onCreated: (sessionId: string) => void
}

type GatewayOption = { id: string; name: string }

type GatewayChoice = { id: string; options: GatewayOption[]; onChange: (hostId: string) => void }

export function NewAgentDialog({
  open,
  onOpenChange,
  sessions,
  leads,
  agentDefaults,
  target = {},
  gatewayName,
  gateways = [],
  onGatewayChange,
  onCreated,
}: NewAgentDialogProps) {
  const newProject = target.cwd === undefined
  const gateway =
    newProject && gateways.length > 1 && onGatewayChange
      ? { id: target.hostId ?? gateways[0]!.id, options: gateways, onChange: onGatewayChange }
      : undefined
  const noun = newProject ? 'New project' : 'New agent'
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">
        <DialogHeader
          title={gatewayName && !gateway ? `${noun} on ${gatewayName}` : noun}
          description={
            newProject
              ? 'Pick a folder on a gateway, optionally name the project, and start its first agent.'
              : 'A named, long-lived session with an avatar and a standing brief that survives every new conversation.'
          }
        />
        <DialogBody>
          <NewAgentForm
            key={`${target.hostId ?? ''}:${target.cwd ?? ''}`}
            sessions={sessions}
            leads={leads}
            agentDefaults={agentDefaults}
            target={target}
            gateway={gateway}
            onCreated={onCreated}
            onCancel={() => onOpenChange(false)}
          />
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}

function NewAgentForm({
  sessions,
  leads,
  agentDefaults,
  target,
  gateway: gatewayChoice,
  onCreated,
  onCancel,
}: {
  sessions: SessionInfo[]
  leads: SessionRow[]
  agentDefaults?: GatewayAgentDefaults
  target: RunTarget
  gateway?: GatewayChoice
  onCreated: (sessionId: string) => void
  onCancel: () => void
}) {
  const form = useRunForm('session', target)
  const { engine } = form
  const newProject = target.cwd === undefined
  const hostCwd = engine.capabilities.hostCwd !== false
  const gateway = target.hostId === undefined ? client() : clientFor(target.hostId)
  const typedDir = normalizeDir(form.cwd.trim())
  const identity = useProjectIdentity(newProject && hostCwd ? gateway : undefined, typedDir)
  const identityBlocks =
    identity.status === 'loading' || identity.status === 'missing' || (identity.status !== 'none' && identity.dir !== typedDir)
  const [projectName, setProjectName] = useState('')
  const [glyph, setGlyph] = useState(NO_GLYPH)
  const [name, setName] = useState('')
  const [brief, setBrief] = useState('')
  const [contextReset, setContextReset] = useState(true)
  const [sleeps, setSleeps] = useState(true)
  const [cwdOnly, setCwdOnly] = useState(false)
  const [lead, setLead] = useState(NO_TEAM)
  const [sharingChoice, setSharingChoice] = useState<Sharing>()
  const [acrossOwners, setAcrossOwners] = useState(false)
  const [creating, setCreating] = useState(false)
  const trimmed = name.trim()
  const profile = form.profiles.find((candidate) => candidate.name === form.profile)
  const allowShared = agentDefaults?.allowShared !== false
  const sharing = sharingChoice ?? newAgentSharing(agentDefaults, profile)
  const leadRow = lead === NO_TEAM ? undefined : leads.find((row) => row.info.agent?.id === lead)
  const owner = newAgentOwner(agentDefaults, profile)
  const leadOwner = leadRow?.info.owner
  const crossOwner = leadRow !== undefined && owner !== leadOwner

  const create = async () => {
    if (!trimmed) {
      return
    }
    const fields = form.sessionFields({ prompt: form.prompt.trim() || undefined })
    if (hostCwd && !fields.cwd) {
      toast.error('Project folder is required')
      return
    }
    if (!gateway) {
      return
    }
    setCreating(true)
    try {
      if (fields.cwd) {
        form.rememberCwd(fields.cwd)
      }
      const named = { name: projectName.trim() || undefined, glyph: glyph === NO_GLYPH ? undefined : glyph }
      if (newProject && fields.cwd && needsMarker(identity, normalizeDir(fields.cwd))) {
        await gateway.writeProjectIdentity({ dir: fields.cwd, ...named })
      }
      const created = await gateway.createAgent({
        name: trimmed,
        config: {
          cwd: fields.cwd,
          profile: fields.profile,
          model: fields.model,
          reasoningEffort: fields.reasoningEffort,
          permissionMode: fields.permissionMode,
          brief: brief.trim() || undefined,
          instructionScope: cwdOnly ? 'cwd' : undefined,
          agentContextReset: contextReset ? undefined : false,
          sleepAfterMs: sleeps ? undefined : 0,
        },
        prompt: fields.prompt,
        lead: lead === NO_TEAM ? undefined : lead,
        ...(sharingChoice && !leadRow ? { sharing: sharingChoice } : {}),
        ...(crossOwner ? { crossOwner: true } : {}),
      })
      if (!created.session) {
        throw new Error('The gateway created the agent without a session')
      }
      onCreated(created.session.id)
    } catch (e) {
      toast.error(errorMessage(e, 'Failed to create the agent'))
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <label className="flex flex-col gap-1">
        <span className="text-label font-medium text-fg-3">Name</span>
        <Input value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} />
      </label>
      {gatewayChoice ? <GatewayField choice={gatewayChoice} /> : null}
      {newProject ? (
        <>
          <CwdField form={form} sessions={sessions} label="Folder" />
          {hostCwd ? (
            <ProjectFields identity={identity} name={projectName} onName={setProjectName} glyph={glyph} onGlyph={setGlyph} />
          ) : null}
        </>
      ) : (
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-label font-medium text-fg-3">Project</span>
          <span className="truncate font-mono text-body-sm text-fg-2" title={target.cwd}>
            {target.cwd}
          </span>
        </div>
      )}
      <div className="flex flex-wrap items-end gap-3">
        <ProfileSelect profiles={form.profiles} value={form.profile} onChange={form.selectProfile} className="min-w-32" />
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-label font-medium text-fg-3">Permission mode</span>
          <PermissionModeSelect variant="form" mode={engine.mode} onModeChange={form.setMode} modes={engine.modes} className="min-w-44" />
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-label font-medium text-fg-3">Model</span>
          <ModelPicker
            value={engine.model}
            onChange={form.setModel}
            models={engine.models}
            defaultModel={engine.defaultModel}
            className="min-w-40"
          />
        </label>
        <EffortField form={form} />
      </div>
      <label className="flex flex-col gap-1">
        <span className="text-label font-medium text-fg-3">Standing brief (optional, survives every new conversation)</span>
        <Textarea
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          rows={3}
          placeholder="e.g. You own the iOS client. Keep it in parity with protocol."
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-label font-medium text-fg-3">First prompt (optional)</span>
        <Textarea value={form.prompt} onChange={(e) => form.setPrompt(e.target.value)} rows={2} placeholder="Leave empty to start idle" />
      </label>
      <div className="flex flex-col gap-2">
        <Toggle checked={contextReset} onChange={setContextReset}>
          Manages its own context <span className="text-fg-4">(context_reset)</span>
        </Toggle>
        <Toggle checked={sleeps} onChange={setSleeps}>
          Sleeps when idle after {SLEEP_MINUTES} min
        </Toggle>
        <Toggle checked={cwdOnly} onChange={setCwdOnly}>
          Loads instruction files from its project folder only <span className="text-fg-4">(not the folders above)</span>
        </Toggle>
        {leads.length ? (
          <label className="flex items-center gap-2 text-body-sm text-fg-2">
            <span>Join a team</span>
            <Select
              items={[
                { value: NO_TEAM, label: 'None' },
                ...leads.map((row) => ({ value: row.info.agent!.id, label: row.info.agent!.name })),
              ]}
              value={lead}
              onValueChange={(value) => setLead(String(value))}
            >
              <SelectTrigger className="min-w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_TEAM}>
                  <SelectItemText>None</SelectItemText>
                </SelectItem>
                {leads.map((row) => (
                  <SelectItem key={row.info.agent!.id} value={row.info.agent!.id}>
                    <SelectItemText>{row.info.agent!.leads ? `${row.info.agent!.name} (team)` : row.info.agent!.name}</SelectItemText>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
        ) : null}
        {crossOwner ? (
          <Toggle checked={acrossOwners} onChange={setAcrossOwners}>
            Join across owners: this agent belongs to {owner ?? 'no owner'}, {leadRow?.info.agent?.name} to {leadOwner ?? 'no owner'}
          </Toggle>
        ) : null}
        <label className="flex items-center gap-2 text-body-sm text-fg-2" title={sharingHint(allowShared, leadRow !== undefined)}>
          <span>Other owners</span>
          <Select
            items={SHARING_ITEMS}
            value={leadRow ? 'private' : sharing}
            onValueChange={(value) => setSharingChoice(value === 'shared' ? 'shared' : 'private')}
            disabled={!allowShared || leadRow !== undefined}
          >
            <SelectTrigger className="min-w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SHARING_ITEMS.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  <SelectItemText>{item.label}</SelectItemText>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      </div>
      <div className="mt-1 flex items-center justify-end gap-2 border-t border-border pt-3">
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button onClick={() => void create()} disabled={creating || !trimmed || (crossOwner && !acrossOwners) || identityBlocks}>
          {creating ? (
            <Spinner className="size-3.5 text-current" />
          ) : newProject ? (
            <FolderPlus className="size-4" />
          ) : (
            <UserPlus className="size-4" />
          )}
          {trimmed ? `Create ${trimmed}` : 'Create agent'}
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

// New project always writes a marker when the folder resolves to no project, named or not; an unreadable one stays.
function needsMarker(state: IdentityState, dir: string): boolean {
  return state.status === 'ready' && state.dir === dir && !state.identity.marker && !state.identity.project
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
        Joins the project <span className="font-medium text-fg-2">{project.name}</span>
      </p>
    )
  }
  if (marker) {
    return <p className="text-body-sm text-fg-3">This folder has a project file that cannot be read.</p>
  }
  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="flex min-w-48 flex-1 flex-col gap-1">
        <span className="text-label font-medium text-fg-3">Project name (saved as .workerdeck.json; empty uses the folder name)</span>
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

function Toggle({ checked, onChange, children }: { checked: boolean; onChange: (checked: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="flex w-fit cursor-pointer items-center gap-2 text-body-sm text-fg-2">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-3.5 accent-(--color-fg-1)" />
      {children}
    </label>
  )
}

function sharingHint(allowShared: boolean, member: boolean): string {
  if (!allowShared) {
    return 'This gateway shares no agents'
  }
  if (member) {
    return 'A member follows its lead'
  }
  return 'Shared: other owners see a card and their shared agents can message this one. Private: invisible to them.'
}
