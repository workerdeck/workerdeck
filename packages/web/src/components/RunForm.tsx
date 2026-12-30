import { useEffect, useId, useMemo, useState } from 'react'
import type { CreateSessionRequest, PermissionMode, QuestionBehavior, SessionInfo } from '@workerdeck/protocol'
import {
  Input,
  PermissionModeSelect,
  QUESTION_BEHAVIORS,
  Select,
  SelectContent,
  SelectItem,
  SelectItemText,
  SelectTrigger,
  SelectValue,
  Textarea,
} from '@workerdeck/ui'
import { ModelPicker } from '@/components/ModelPicker.tsx'
import { ProfileSelect } from '@/components/ProfileSelect.tsx'
import { client } from '@/lib/client.ts'
import { clientFor } from '@/lib/hosts.ts'
import { engineFormOptions } from '@/lib/engine.ts'
import { readPref, writePref } from '@/lib/storage.ts'
import { type DefaultsKind } from '@/lib/settings.ts'
import { useProfileChoice } from '@/hooks/useProfiles.ts'

const CWD_KEY = 'workerdeck.last-cwd'

function useCwdCandidates(sessions: SessionInfo[], hostId: string | undefined): string[] {
  const [roots, setRoots] = useState<string[]>([])
  useEffect(() => {
    ;(hostId === undefined ? client() : clientFor(hostId))
      ?.listHostRoots()
      .then((r) => setRoots(r.roots.map((root) => root.path)))
      // A gateway serving no host files is the normal case, and the field still takes a typed path.
      .catch(() => setRoots([]))
  }, [hostId])
  return useMemo(() => {
    const last = readPref(CWD_KEY)
    const ordered = [
      ...(last ? [last] : []),
      ...[...sessions].sort((a, b) => (b.lastActivityAt ?? b.createdAt) - (a.lastActivityAt ?? a.createdAt)).map((s) => s.cwd),
      ...roots,
    ]
    return [...new Set(ordered)].slice(0, 12)
  }, [sessions, roots])
}

// Deliberately not configurable: an unattended job that stops at every file write has not run.
const MODE_FALLBACK: Record<DefaultsKind, PermissionMode> = {
  session: 'default',
  job: 'acceptEdits',
}

// A job has nobody to ask, so it answers itself; a session has a watcher, so it asks.
const QUESTIONS_FALLBACK: Record<DefaultsKind, QuestionBehavior> = {
  session: 'ask',
  job: 'auto',
}

export type RunForm = ReturnType<typeof useRunForm>

export type RunTarget = { hostId?: string; cwd?: string }

export function useRunForm(kind: DefaultsKind, target: RunTarget = {}) {
  const [cwd, setCwd] = useState(() => target.cwd ?? readPref(CWD_KEY) ?? '')
  const [prompt, setPrompt] = useState('')
  // Empty means "whatever the profile says": the gateway fills any omitted field from `ProfileInfo.defaults`.
  const [model, setModel] = useState('')
  const [modeChoice, setModeChoice] = useState<PermissionMode | undefined>(undefined)
  const [effort, setEffort] = useState('')
  const [questions, setQuestions] = useState<QuestionBehavior>(QUESTIONS_FALLBACK[kind])
  const { profiles, profile, selected, select: selectProfile } = useProfileChoice(target.hostId)
  const mode =
    modeChoice ?? selected?.defaults?.permissionMode ?? (kind === 'session' ? selected?.capabilities?.defaultPermissionMode : undefined) ?? MODE_FALLBACK[kind]
  const engine = engineFormOptions(selected, mode, model)

  // `allowBypass` is the caller's: an interactive session pre-authorizes `bypassPermissions` because the CLI refuses
  // the switch mid-session, while a job makes it an opt-in.
  const sessionFields = (options: { prompt?: string; allowBypass?: boolean }): CreateSessionRequest => ({
    // Omitted for an engine with no host filesystem, which would otherwise drag a never-opened path through `allowedCwdRoots`.
    cwd: engine.capabilities.hostCwd === false ? undefined : cwd.trim(),
    profile: profile || undefined,
    prompt: options.prompt,
    permissionMode: engine.mode,
    model: engine.model.trim() || undefined,
    // Only a value the current model offers: a sticky choice from another profile must not 400.
    reasoningEffort: effort && engine.reasoningEfforts.includes(effort) ? effort : undefined,
    questionBehavior: engine.capabilities.interactiveApprovals ? questions : undefined,
    ...(engine.capabilities.settingSources
      ? {
          settingSources: ['user' as const, 'project' as const],
          allowDangerouslySkipPermissions: options.allowBypass || undefined,
        }
      : {}),
  })

  const rememberCwd = (used: string) => writePref(CWD_KEY, cwd.trim() || used)

  return {
    hostId: target.hostId,
    cwd,
    setCwd,
    prompt,
    setPrompt,
    mode: engine.mode,
    setMode: setModeChoice as (mode: PermissionMode) => void,
    model,
    setModel,
    effort,
    setEffort,
    questions,
    setQuestions,
    profiles,
    profile,
    selectProfile,
    engine,
    engineName: selected?.engine ?? 'claude',
    sessionFields,
    rememberCwd,
  }
}

export function QuestionsField({ form }: { form: RunForm }) {
  if (!form.engine.capabilities.interactiveApprovals) {
    return null
  }
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-label font-medium text-fg-3">Questions</span>
      <Select
        items={QUESTION_BEHAVIORS.map((b) => ({ value: b.value, label: b.label }))}
        value={form.questions}
        onValueChange={(value) => form.setQuestions(value as QuestionBehavior)}
      >
        <SelectTrigger className="min-w-36">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {QUESTION_BEHAVIORS.map((b) => (
            <SelectItem key={b.value} value={b.value}>
              <SelectItemText>{`${b.label} - ${b.description}`}</SelectItemText>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  )
}

export interface RunFormFieldsProps {
  form: RunForm
  sessions: SessionInfo[]
  promptLabel: string
  promptPlaceholder?: string
  extras?: React.ReactNode
  actions?: React.ReactNode
}

export function RunFormFields({
  form,
  sessions,
  promptLabel,
  promptPlaceholder = 'e.g. /verify-content 42, or a task description',
  extras,
  actions,
}: RunFormFieldsProps) {
  const { engine } = form

  return (
    <>
      <CwdField form={form} sessions={sessions} />
      <label className="flex flex-col gap-1">
        <span className="text-label font-medium text-fg-3">{promptLabel}</span>
        <Textarea value={form.prompt} onChange={(e) => form.setPrompt(e.target.value)} rows={2} placeholder={promptPlaceholder} />
      </label>
      <div className="flex flex-wrap items-end gap-3">
        <ProfileSelect profiles={form.profiles} value={form.profile} onChange={form.selectProfile} className="min-w-32" />
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-label font-medium text-fg-3">Permission mode</span>
          <PermissionModeSelect variant="form" mode={engine.mode} onModeChange={form.setMode} modes={engine.modes} className="min-w-44" />
        </label>
        {extras}
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-label font-medium text-fg-3">Model</span>
          <ModelPicker value={engine.model} onChange={form.setModel} models={engine.models} defaultModel={engine.defaultModel} className="min-w-40" />
        </label>
        <EffortField form={form} />
        {actions}
      </div>
    </>
  )
}

export function CwdField({ form, sessions, label = 'Working directory' }: { form: RunForm; sessions: SessionInfo[]; label?: string }) {
  if (form.engine.capabilities.hostCwd === false) {
    return null
  }
  return <FolderField hostId={form.hostId} sessions={sessions} value={form.cwd} onChange={form.setCwd} label={label} />
}

export function FolderField({
  hostId,
  sessions,
  value,
  onChange,
  label,
}: {
  hostId: string | undefined
  sessions: SessionInfo[]
  value: string
  onChange: (value: string) => void
  label: string
}) {
  const candidates = useCwdCandidates(sessions, hostId)
  const listId = useId()
  return (
    <label className="flex flex-col gap-1">
      <span className="text-label font-medium text-fg-3">{label}</span>
      <Input
        value={value}
        list={listId}
        onChange={(e) => onChange(e.target.value)}
        placeholder="/path/to/project"
        spellCheck={false}
        className="font-mono"
      />
      <datalist id={listId}>
        {candidates.map((path) => (
          <option key={path} value={path} />
        ))}
      </datalist>
    </label>
  )
}

export function rememberFolder(dir: string): void {
  writePref(CWD_KEY, dir)
}

export function EffortField({ form }: { form: RunForm }) {
  const { engine } = form
  if (engine.reasoningEfforts.length === 0) {
    return null
  }
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-label font-medium text-fg-3">Effort</span>
      <Select
        items={[{ value: 'default', label: 'Default' }, ...engine.reasoningEfforts.map((e) => ({ value: e, label: e }))]}
        value={form.effort || 'default'}
        onValueChange={(value) => form.setEffort(value === 'default' ? '' : String(value))}
      >
        <SelectTrigger className="min-w-28">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {['default', ...engine.reasoningEfforts].map((e) => (
            <SelectItem key={e} value={e}>
              <SelectItemText>{e}</SelectItemText>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  )
}
