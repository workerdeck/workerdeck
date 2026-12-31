import type { SessionRunnerConfig } from '@workerdeck/core'
import {
  errorMessage,
  projectRoot,
  type AgentConfig,
  type AgentConversation,
  type AgentInfo,
  type AutoCompact,
  type SessionAgentRequest,
  type SessionInfo,
  type SessionSettings,
  type UpdateAgentRequest,
} from '@workerdeck/protocol'
import type { ServerContext } from '../context.ts'
import { fail } from '../lib/http.ts'
import { refuseRemovedFields } from '../lib/removed-fields.ts'
import type { StoredAgent } from '../services/agent-store.ts'
import { isAgentRefusal, type AgentRefusal, type RetireOutcome } from '../services/agents.ts'
import type { AuthContext } from '../services/auth.ts'
import { requestedConfig, type SessionRecord } from '../services/session-records.ts'
import { announceLeave, announceRemoteMembersLeft, joinRemoteLead } from '../mesh/local.ts'
import { entryInfo } from './conversations.ts'
import { vetCreateRequest } from './create-vet.ts'

export type IdentityInput = {
  name?: unknown
  config?: AgentConfig
  lead?: unknown
  temporary?: boolean
}

export type NamedSession = { agent: StoredAgent; session: SessionInfo }

const REQUESTED_KEYS = [
  'cwd',
  'profile',
  'model',
  'reasoningEffort',
  'permissionMode',
  'allowDangerouslySkipPermissions',
  'agentContextReset',
] as const

// Record, then index row, then engine start: a team member never runs a turn unnamed (docs/PACKAGES.md, server).
export async function createNamedSession(
  ctx: ServerContext,
  identity: IdentityInput,
  request: Record<string, unknown>,
  auth: AuthContext,
): Promise<NamedSession> {
  const agents = ctx.agents
  const draft = settled(
    agents.draft({
      name: identity.name,
      config: { ...configOfRequest(request), ...identity.config },
      lead: identity.lead,
      temporary: identity.temporary,
    }),
  )
  const vetted = vetCreateRequest(ctx, request, auth)
  if (!vetted.ok) {
    fail(vetted.status, vetted.error)
  }
  const config = ctx.factory.buildRunnerConfig(vetted.request, { operator: ctx.auth.isOperator(auth), person: auth.person })
  let agent: StoredAgent | undefined
  let stamped = draft
  let cwd: string | undefined
  try {
    const runner = await ctx.factory.createRunner(config, {
      id: draft.id,
      name: draft.name,
      instructionScope: draft.config.instructionScope,
      autoCompact: draft.config.autoCompact,
      agent: true,
      member: draft.lead !== undefined,
      temporary: draft.temporary === true,
      identity: async (built) => {
        cwd = built.info().cwd
        stamped = { ...draft, face: agents.assignFace(draft, draft.avatarSeed, cwd) }
        return { agent: stamped }
      },
      beforeStart: async () => {
        agent = settled(await ctx.agents.create(stamped, cwd))
      },
    })
    const root = runner.info().cwd ? ctx.projects.rootFor(runner.info().cwd) : undefined
    if (root !== undefined) {
      ctx.projectRegistry.set(projectRoot(root), true)
    }
    return { agent: agents.get(runner.id) ?? agent!, session: runner.info() }
  } catch (error) {
    if (!agent) {
      await ctx.records.discard(draft.id)
    }
    throw error
  }
}

// POST /agents: the identity and its settings in one body; the settings become the session's create request.
export function requestFromConfig(config: AgentConfig, prompt: string | undefined): Record<string, unknown> {
  return stripUndefined({
    cwd: config.cwd,
    profile: config.profile,
    model: config.model,
    reasoningEffort: config.reasoningEffort,
    permissionMode: config.permissionMode,
    allowDangerouslySkipPermissions: config.permissionMode === 'bypassPermissions' ? true : undefined,
    agentContextReset: config.agentContextReset ?? true,
    prompt,
  })
}

export function identityOf(agent: SessionAgentRequest): IdentityInput {
  refuseRemovedFields(agent)
  return {
    name: agent.name,
    config: stripUndefined({ instructionScope: agent.instructionScope, sleepAfterMs: agent.sleepAfterMs }),
    lead: agent.lead,
  }
}

// The caller holds the session's lifecycle lock.
export async function updateIdentity(ctx: ServerContext, info: SessionInfo, input: SessionAgentRequest): Promise<StoredAgent> {
  const { instructionScope, sleepAfterMs, ...identity } = input
  const config = stripUndefined({ instructionScope, sleepAfterMs })
  return settled(await updateAgentLocked(ctx, info.id, { ...identity, ...(Object.keys(config).length > 0 ? { config } : {}) }))
}

// Every leaving session is gated and fenced first, then the tombstones land, then each record closes. A close that
// fails keeps its session gated and fenced (no work, no wake) for the retry or the startup pass to finish.
export function retireAgent(
  ctx: ServerContext,
  id: string,
  members: 'release' | 'retire',
  guard?: () => Promise<void>,
): Promise<RetireOutcome> {
  const crew = ctx.agents.members(id).map((member) => member.id)
  return ctx.locks.run([id, ...crew], async () => {
    const agent = ctx.agents.get(id)
    if (!agent) {
      fail(404, 'agent not found')
    }
    if (ctx.agents.members(id).some((member) => !crew.includes(member.id))) {
      fail(409, `${agent.name}'s team changed; try again`)
    }
    await guard?.()
    const leaves = (member: string): boolean => members === 'retire' || ctx.agents.get(member)?.temporary === true
    const leaving = [id, ...crew.filter((member) => !ctx.agents.frozen(member) && leaves(member))]
    for (const gone of leaving) {
      await hold(ctx, gone)
    }
    let outcome: RetireOutcome | AgentRefusal
    try {
      outcome = await ctx.agents.retire(id, members)
    } catch (error) {
      leaving.forEach((gone) => release(ctx, gone))
      throw error
    }
    if (isAgentRefusal(outcome)) {
      leaving.forEach((gone) => release(ctx, gone))
      fail(outcome.status, outcome.error)
    }
    for (const gone of outcome.retired) {
      if (gone.lead !== undefined) {
        announceLeave(ctx, gone.id, gone.lead, gone.leadOp)
      }
      announceRemoteMembersLeft(ctx.mesh, gone.id, gone.remoteMembers)
    }
    const retired = new Set(outcome.retired.map((gone) => gone.id))
    leaving.filter((gone) => !retired.has(gone)).forEach((gone) => release(ctx, gone))
    const failures: unknown[] = []
    for (const gone of outcome.retired) {
      await finishRetired(ctx, gone.id).catch((error: unknown) => failures.push(error))
    }
    if (failures.length > 0) {
      fail(500, `retired, but closing did not finish (${errorMessage(failures[0])}); delete it again to finish`)
    }
    return outcome
  })
}

// Idempotent: closes a tombstoned session's record and removes its runner. The caller holds its lifecycle lock.
export async function finishRetired(ctx: ServerContext, id: string): Promise<void> {
  await hold(ctx, id)
  const record = await ctx.records.get(id)
  if (record && record.closedAt === undefined) {
    await ctx.cuts.closeLocked(id, { holdOnFailure: true })
  }
  await endSession(ctx, id)
  release(ctx, id)
}

async function hold(ctx: ServerContext, id: string): Promise<void> {
  ctx.locks.hold(id)
  await ctx.parking.fence(id)
}

function release(ctx: ServerContext, id: string): void {
  ctx.locks.release(id)
  ctx.parking.unfence(id)
}

// A real close (loud: `session_closed` goes out). The caller holds the session's lifecycle lock.
export async function endSession(ctx: ServerContext, id: string): Promise<void> {
  await ctx.cuts.closeLocked(id)
  ctx.registry.remove(id)
  // After a reset that failed to start there is no runner whose close would end the shells it kept.
  for (const shell of ctx.shells?.list(id) ?? []) {
    if (shell.status === 'running') {
      ctx.shells?.kill(id, shell.id, 'killed')
    }
  }
  await ctx.parking.discard(id)
  ctx.attachmentStore.drop(id)
  ctx.producedFiles.drop(id)
  ctx.hostImages.drop(id)
  ctx.widgets?.drop(id)
  ctx.questions.delete(id)
}

export async function reconcileIdentity(ctx: ServerContext, onError: (error: unknown) => void, dropOrphans: boolean): Promise<void> {
  for (const tombstone of ctx.agents.tombstones()) {
    const record = await ctx.records.get(tombstone.id).catch((error: unknown) => {
      onError(error)
      return null
    })
    if (!record || record.closedAt !== undefined) {
      continue
    }
    try {
      await ctx.locks.run([tombstone.id], () => finishRetired(ctx, tombstone.id))
    } catch (error) {
      onError(error)
    }
  }
  const orphans: StoredAgent[] = []
  for (const agent of ctx.agents.indexed()) {
    try {
      const record = await ctx.records.get(agent.id)
      if (record) {
        await syncSettingsCache(ctx, agent.id)
      } else {
        orphans.push(agent)
      }
    } catch (error) {
      onError(error)
    }
  }
  if (!dropOrphans) {
    return
  }
  if (orphans.length === 0) {
    return
  }
  await ctx.agents.drop(orphans.map((agent) => agent.id))
  for (const agent of orphans) {
    onError(new Error(`agent ${agent.name} (${agent.id}) has no session record; dropped from the index`))
  }
}

export function updateAgent(
  ctx: ServerContext,
  agent: StoredAgent,
  patch: UpdateAgentRequest,
  auth?: AuthContext,
  guard?: () => Promise<AgentRefusal | null>,
): Promise<StoredAgent | AgentRefusal> {
  return ctx.locks.run([agent.id], async () => (await guard?.()) ?? (await updateAgentLocked(ctx, agent.id, patch, auth)))
}

// The whole patch is validated before anything is written; the record (settings) is written first, then the
// index. An index write that refuses (a name taken meanwhile) restores the record's settings; one that throws leaves
// the record as the authority and the cache reconciled from it.
async function updateAgentLocked(
  ctx: ServerContext,
  id: string,
  patch: UpdateAgentRequest,
  auth?: AuthContext,
): Promise<StoredAgent | AgentRefusal> {
  await syncSettingsCache(ctx, id)
  const current = ctx.agents.get(id)
  if (!current) {
    return { status: 404, error: `no such agent: ${id}` }
  }
  refuseRemovedFields(patch)
  const own = ctx.mesh?.identity.gatewayId
  if (typeof patch.lead === 'string' && own !== undefined && patch.lead.startsWith(`${own}:`)) {
    patch = { ...patch, lead: patch.lead.slice(own.length + 1) }
  }
  if (typeof patch.lead === 'string' && patch.lead.includes(':')) {
    const at = patch.lead.indexOf(':')
    const { lead: _lead, ...rest } = patch
    const restRefused = Object.keys(rest).length ? ctx.agents.previewUpdate(id, rest) : null
    if (restRefused) {
      return restRefused
    }
    const joined = await joinRemoteLead(ctx, id, patch.lead.slice(0, at), patch.lead.slice(at + 1))
    if (isAgentRefusal(joined) || Object.keys(rest).length === 0) {
      return joined
    }
    return await updateAgentLocked(ctx, id, rest, auth)
  }
  const leadBefore = current.lead
  const refused = ctx.agents.previewUpdate(id, patch)
  if (refused) {
    return refused
  }
  let requested: SessionRunnerConfig | undefined
  if (patch.config !== undefined && auth && REQUESTED_KEYS.some((key) => key in patch.config!)) {
    const vetted = await requestedFrom(ctx, id, current.config, patch.config, auth, true)
    if (isAgentRefusal(vetted)) {
      return vetted
    }
    requested = vetted
    const late = ctx.agents.previewUpdate(id, patch)
    if (late) {
      return late
    }
  }
  const previous = requested === undefined ? undefined : await ctx.records.get(id)
  await writeRequested(ctx, id, requested)
  let outcome: StoredAgent | AgentRefusal
  try {
    outcome = await ctx.agents.update(current.id, patch)
  } catch (error) {
    await syncSettingsCache(ctx, id).catch(() => {})
    throw error
  }
  if (isAgentRefusal(outcome)) {
    await restoreRequested(ctx, id, previous)
    await syncSettingsCache(ctx, id)
  } else if (leadBefore !== undefined && outcome.lead !== leadBefore) {
    announceLeave(ctx, id, leadBefore, current.leadOp)
  }
  if (!isAgentRefusal(outcome) && outcome.config.autoCompact !== current.config.autoCompact) {
    await applyAutoCompact(ctx, id, outcome.config.autoCompact)
  }
  return outcome
}

// Saved either way: an engine that refuses it live reads it on its next start.
async function applyAutoCompact(ctx: ServerContext, id: string, value: AutoCompact | undefined): Promise<void> {
  try {
    await ctx.registry.get(id)?.setAutoCompact?.(value)
  } catch (error) {
    console.warn(`[workerdeck] could not apply autoCompact to ${id}: ${errorMessage(error)}`)
  }
}

// The engine settings `updateAgentLocked` would request for `patch`, vetted the same way, with nothing written.
export async function previewSettings(
  ctx: ServerContext,
  id: string,
  patch: Record<string, unknown>,
  auth: AuthContext,
): Promise<{ before: AgentConfig; after: AgentConfig } | AgentRefusal> {
  const current = ctx.agents.get(id)
  if (!current) {
    return { status: 404, error: `no such agent: ${id}` }
  }
  const record = await ctx.records.get(id)
  const canonical = record?.requested ?? record?.running
  const vetted = await requestedFrom(ctx, id, current.config, patch, auth, true)
  if (isAgentRefusal(vetted)) {
    return vetted
  }
  return { before: canonical ? settingsFrom(current.config, canonical) : current.config, after: settingsFrom(current.config, vetted) }
}

// Shared by `PATCH /agents/:id` and `PATCH /sessions/:id { config }`: the next conversation's settings, vetted as a create
// would be. They apply at the next cut, never to the running conversation.
async function requestedFrom(
  ctx: ServerContext,
  id: string,
  base: AgentConfig,
  patch: Record<string, unknown>,
  auth: AuthContext,
  named: boolean,
): Promise<SessionRunnerConfig | AgentRefusal> {
  const record = await ctx.records.get(id)
  const canonical = record?.requested ?? record?.running
  const before: Record<string, unknown> = canonical ? settingsFrom(base, canonical) : base
  const merged: Record<string, unknown> = { ...before, ...patch }
  // A new profile without a model of its own picks that profile's default, not the old engine's id.
  if ('profile' in patch && !('model' in patch) && patch.profile !== before.profile) {
    delete merged.model
  }
  for (const key of Object.keys(merged)) {
    if (merged[key] === null) {
      delete merged[key]
    }
  }
  const request = requestFromConfig(merged as AgentConfig, undefined)
  if (!named && merged.agentContextReset === undefined) {
    delete request.agentContextReset
  }
  const vetted = vetCreateRequest(ctx, request, auth)
  if (!vetted.ok) {
    return { status: vetted.status, error: vetted.error }
  }
  return requestedConfig(ctx.factory.buildRunnerConfig(vetted.request, { operator: ctx.auth.isOperator(auth), person: auth.person }))
}

// `PATCH /sessions/:id { config }`, for every session; a named one goes through its agent's edit. The caller holds the
// session's lifecycle lock.
export async function editSettings(
  ctx: ServerContext,
  info: SessionInfo,
  patch: Record<string, unknown>,
  auth: AuthContext,
): Promise<SessionSettings> {
  if (ctx.agents.get(info.id)) {
    settled(await updateAgentLocked(ctx, info.id, { config: patch as AgentConfig }, auth))
  } else {
    const record = await ctx.records.get(info.id)
    if (!record || record.closedAt !== undefined) {
      fail(404, 'session not found')
    }
    const canonical = record.requested ?? record.running
    const base: AgentConfig = typeof canonical?.agentContextReset === 'boolean' ? { agentContextReset: canonical.agentContextReset } : {}
    const vetted = await requestedFrom(ctx, info.id, base, patch, auth, false)
    if (isAgentRefusal(vetted)) {
      fail(vetted.status, vetted.error)
    }
    await writeRequested(ctx, info.id, vetted)
  }
  const latest = await ctx.records.get(info.id)
  return settingsOf(latest?.requested ?? latest?.running)
}

export function settingsOf(config: SessionRunnerConfig | undefined): SessionSettings {
  const shown = settingsFrom({}, config ?? {}) as SessionSettings
  return typeof config?.agentContextReset === 'boolean' ? { ...shown, agentContextReset: config.agentContextReset } : shown
}

// The record's `requested`: what the next conversation starts from.
async function writeRequested(ctx: ServerContext, id: string, settings: SessionRunnerConfig | undefined): Promise<void> {
  if (settings === undefined) {
    return
  }
  const record = await ctx.records.get(id)
  if (!record || record.closedAt !== undefined) {
    return
  }
  await ctx.records.transactDurable(id, (latest) => {
    const next: SessionRecord = { ...latest! }
    next.requested = withSettings(latest!.requested ?? latest!.running, settings)
    return next
  })
}

// An index write that refused takes back the settings written just before it, so a refused PATCH changes nothing.
async function restoreRequested(ctx: ServerContext, id: string, previous: SessionRecord | null | undefined): Promise<void> {
  if (!previous || previous.closedAt !== undefined) {
    return
  }
  await ctx.records.transactDurable(id, (latest) => {
    const next: SessionRecord = { ...latest! }
    if (previous.requested === undefined) {
      delete next.requested
    } else {
      next.requested = previous.requested
    }
    return next
  })
}

// The index keeps a copy of the record's engine settings for readers that cannot wait on a record; this brings it back
// in line after a partial failure and at startup.
export async function syncSettingsCache(ctx: ServerContext, id: string): Promise<void> {
  const record = await ctx.records.get(id)
  const requested = record?.requested ?? record?.running
  if (!requested || !ctx.agents.get(id) || ctx.agents.frozen(id)) {
    return
  }
  await ctx.agents.patch(id, (agent) => {
    const config = settingsFrom(agent.config, requested)
    return config === agent.config ? agent : { ...agent, config }
  })
}

const SETTING_KEYS = ['cwd', 'profile', 'model', 'reasoningEffort', 'permissionMode'] as const

// Set and cleared from `requested`: the record is the authority for the engine settings an agent shows.
function settingsFrom(config: AgentConfig, requested: SessionRunnerConfig): AgentConfig {
  const next: Record<string, unknown> = { ...config }
  let changed = false
  for (const key of SETTING_KEYS) {
    const value = (requested as Record<string, unknown>)[key]
    const wanted = typeof value === 'string' ? value : undefined
    if (next[key] !== wanted) {
      changed = true
      if (wanted === undefined) {
        delete next[key]
      } else {
        next[key] = wanted
      }
    }
  }
  return changed ? (next as AgentConfig) : config
}

function withSettings(base: SessionRunnerConfig | undefined, settings: SessionRunnerConfig): SessionRunnerConfig {
  const next: Record<string, unknown> = { ...base }
  for (const key of REQUESTED_KEYS) {
    const value = (settings as Record<string, unknown>)[key]
    if (value === undefined) {
      delete next[key]
    } else {
      next[key] = value
    }
  }
  return next as SessionRunnerConfig
}

export function agentInfoOf(ctx: ServerContext, agent: StoredAgent, record: SessionRecord | null): AgentInfo {
  const info = ctx.agents.public(agent)
  const requested = record?.requested ?? record?.running
  return {
    ...info,
    config: requested ? settingsFrom(info.config, requested) : info.config,
    ...(record?.startFailed ? { startFailed: record.startFailed.error } : {}),
    ...(record?.pendingPrompt?.state === 'uncertain' ? { undelivered: record.pendingPrompt.text } : {}),
  }
}

// Each past row is checked against its own frozen auth.
export async function pastConversations(ctx: ServerContext, id: string, auth: AuthContext): Promise<AgentConversation[]> {
  const history = (await ctx.records.get(id))?.conversations ?? []
  const rows: AgentConversation[] = []
  for (let index = history.length - 1; index >= 0; index--) {
    const entry = history[index]!
    if (ctx.auth.canSee(auth, entryInfo(id, entry))) {
      rows.push({
        n: entry.n,
        startedAt: entry.startedAt,
        endedAt: entry.endedAt,
        ...(entry.title ? { title: entry.title } : {}),
        ...(entry.transcript ? { transcript: entry.transcript } : {}),
      })
    }
  }
  return rows
}

export function settled<T extends object>(outcome: T | AgentRefusal): T {
  if (isAgentRefusal(outcome)) {
    fail(outcome.status, outcome.error)
  }
  return outcome
}

function configOfRequest(request: Record<string, unknown>): AgentConfig {
  const pick = (key: string): string | undefined => (typeof request[key] === 'string' ? (request[key] as string) : undefined)
  return stripUndefined({
    cwd: pick('cwd'),
    profile: pick('profile'),
    model: pick('model'),
    reasoningEffort: pick('reasoningEffort'),
    permissionMode: pick('permissionMode') as AgentConfig['permissionMode'],
  })
}

export function stripUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T
}
