import { isAbsolute } from 'node:path'
import type { AgentCreateInput, AgentDoneInput, AgentRemoveInput, AgentToolDirectory, AgentUpdateInput, Runner } from '@workerdeck/core'
import {
  AGENT_SETTING_KEYS,
  LEAD_MEMBERS_MAX,
  avatarChoiceError,
  agentHandoffText,
  errorMessage,
  modelMatches,
  type AgentConfig,
  type AgentConfigPatch,
  type AgentCreateProposal,
  type AgentHandoff,
  type AgentSettingChange,
  type AgentUpdateProposal,
  type ModelOption,
  type ProfileInfo,
  type UpdateAgentRequest,
} from '@workerdeck/protocol'
import type { ServerContext } from '../context.ts'
import { engineOf } from '../lib/profile-env.ts'
import { changeFace } from '../routes/agents.ts'
import { vetCreateRequest } from '../routes/create-vet.ts'
import {
  createNamedSession,
  previewSettings,
  requestFromConfig,
  retireAgent,
  stripUndefined,
  updateAgent,
} from '../routes/named-sessions.ts'
import type { StoredAgent } from './agent-store.ts'
import { isAgentRefusal, type AgentRefusal } from './agents.ts'
import type { AuthContext } from './auth.ts'

// A person allowed the card, and only an operator may (`proposalRefusal`), so the create runs as one.
const APPROVED: AuthContext = { ok: true, operator: true }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

class KeptOnTeam extends Error {}

export type LeadAgentOptions = { onError?: (error: unknown, sessionId: string) => void }

// The agent tools behind the gateway: a lead creates, changes and removes its own members (and changes itself), a
// temporary member reports and retires once the turn that reported ends.
export class LeadAgentService implements AgentToolDirectory {
  readonly #context: () => ServerContext
  readonly #onError: (error: unknown, sessionId: string) => void
  readonly #leaving = new Set<string>()
  readonly #pending = new Map<string, () => void>()
  // Every engine setting as planUpdate saw it, kept off the card: the apply refuses when any of them moved.
  readonly #seen = new WeakMap<AgentUpdateProposal, AgentConfig>()

  constructor(context: () => ServerContext, options: LeadAgentOptions = {}) {
    this.#context = context
    this.#onError = options.onError ?? (() => {})
  }

  async plan(from: string, input: AgentCreateInput): Promise<AgentCreateProposal> {
    this.#leadOf(from)
    const leadInfo = this.#ctx.registry.get(from)?.info()
    const profileName = input.profile ?? leadInfo?.profile
    const profile = profileName === undefined ? undefined : this.#knownProfile(profileName)
    const sameProfile = profileName === leadInfo?.profile
    const cwd = input.cwd ?? leadInfo?.cwd
    if (!cwd || !isAbsolute(cwd)) {
      throw new Error('cwd must be an absolute path')
    }
    this.#checkModel(profileName, input.model)
    const effort = input.reasoningEffort ?? (sameProfile ? (leadInfo?.effort ?? undefined) : undefined)
    const proposal: AgentCreateProposal = {
      name: input.name,
      cwd,
      prompt: input.prompt,
      ...(profileName === undefined ? {} : { profile: profileName }),
      engine: engineOf(profile),
      ...((input.model ?? (sameProfile ? leadInfo?.model : undefined)) ? { model: input.model ?? leadInfo?.model } : {}),
      ...(effort ? { reasoningEffort: effort } : {}),
      ...((input.permissionMode ?? leadInfo?.permissionMode) ? { permissionMode: input.permissionMode ?? leadInfo?.permissionMode } : {}),
      temporary: input.temporary === true,
    }
    this.#vet(from, proposal)
    return proposal
  }

  async create(from: string, proposal: AgentCreateProposal): Promise<string> {
    this.#leadOf(from)
    const created = await createNamedSession(
      this.#ctx,
      { name: proposal.name, config: {}, lead: from, temporary: proposal.temporary },
      this.#memberRequest(from, proposal),
      APPROVED,
    )
    const kind = proposal.temporary ? 'temporary member' : 'member'
    return (
      `created ${created.agent.name} (${created.session.id}) as a ${kind} of your team; it is working on your prompt. ` +
      `Message it with peers_send.` +
      (proposal.temporary ? ' It reports back with agent_done and then retires.' : '')
    )
  }

  async done(from: string, input: AgentDoneInput): Promise<string> {
    const agent = this.#ctx.agents.get(from)
    if (!agent || agent.temporary !== true || agent.lead === undefined) {
      throw new Error('only a temporary team member reports with agent_done')
    }
    if (this.#leaving.has(from)) {
      throw new Error('you already reported; end your turn')
    }
    const handoff: AgentHandoff = {
      summary: input.summary,
      ...(input.commits && input.commits.length > 0 ? { commits: input.commits } : {}),
      ...(input.open && input.open.length > 0 ? { open: input.open } : {}),
      at: Date.now(),
    }
    const stored = await this.#ctx.agents.patch(from, (current) => ({ ...current, handoff }))
    if (isAgentRefusal(stored)) {
      throw new Error(stored.error)
    }
    const lead = agent.lead
    const sent = this.#ctx.peers ? await this.#ctx.peers.send(from, lead, agentHandoffText(agent.name, handoff)) : undefined
    this.#leaving.add(from)
    this.#retireWhenIdle(from)
    const delivered =
      sent?.delivered === true
        ? 'Your lead has the handoff.'
        : `The handoff is kept, but did not reach your lead${sent && !sent.delivered ? ` (${sent.reason})` : ''}.`
    return `${delivered} This agent retires when this turn ends: end your turn now and start no new work.`
  }

  async planUpdate(from: string, input: AgentUpdateInput): Promise<AgentUpdateProposal> {
    const target = this.#teamAgent(from, input.agent)
    const name = input.name !== undefined && input.name !== target.name ? input.name : undefined
    if (name !== undefined && (UUID.test(name) || this.#ctx.agents.get(name) || this.#ctx.agents.tombstone(name))) {
      throw new Error(`${name} reads as an agent id; pick a name`)
    }
    if (input.keep === true && target.temporary !== true) {
      throw new Error(`${target.name} is not a temporary member; there is nothing to keep`)
    }
    if (input.avatar) {
      const error = avatarChoiceError(input.avatar)
      if (error) {
        throw new Error(error)
      }
    }
    const identity: UpdateAgentRequest = { ...(name ? { name } : {}), ...(input.keep === true ? { temporary: false as const } : {}) }
    const refused = Object.keys(identity).length > 0 ? this.#ctx.agents.previewUpdate(target.id, identity) : null
    if (refused) {
      throw new Error(refused.error)
    }
    const { changes, before } = await this.#settingChanges(target, input)
    if (!name && !input.avatar && input.keep !== true && changes.length === 0) {
      throw new Error(`nothing to change: ${target.name} already has these settings`)
    }
    const proposal: AgentUpdateProposal = {
      id: target.id,
      agent: target.name,
      self: target.id === from,
      changes,
      ...(name ? { name } : {}),
      ...(input.avatar ? { avatar: input.avatar } : {}),
      ...(input.keep === true ? { keep: true as const } : {}),
    }
    if (before) {
      this.#seen.set(proposal, before)
    }
    return proposal
  }

  async update(from: string, proposal: AgentUpdateProposal): Promise<string> {
    const target = this.#teamMember(from, proposal.id)
    const config = Object.fromEntries(proposal.changes.map((change) => [change.setting, change.after ?? null])) as AgentConfigPatch
    const patch: UpdateAgentRequest = {
      ...(proposal.name ? { name: proposal.name } : {}),
      ...(proposal.keep ? { temporary: false as const } : {}),
      ...(proposal.changes.length > 0 ? { config } : {}),
    }
    const faceError = proposal.avatar ? avatarChoiceError(proposal.avatar) : null
    if (faceError) {
      throw new Error(faceError)
    }
    if (Object.keys(patch).length > 0) {
      const updated = await updateAgent(this.#ctx, target, patch, APPROVED, () => this.#drift(from, proposal, config))
      if (isAgentRefusal(updated)) {
        throw new Error(updated.error)
      }
      if (proposal.keep) {
        this.#cancelRetire(target.id)
      }
    }
    if (proposal.avatar) {
      const changed = await changeFace(this.#ctx, this.#ctx.agents.get(target.id) ?? target, proposal.avatar)
      if (isAgentRefusal(changed)) {
        throw new Error(`${Object.keys(patch).length > 0 ? 'the rest is applied, but ' : ''}the avatar did not change: ${changed.error}`)
      }
    }
    return updateText(proposal)
  }

  async remove(from: string, input: AgentRemoveInput): Promise<string> {
    const target = this.#teamAgent(from, input.agent)
    if (target.id === from) {
      throw new Error('agent_remove takes one of your members, never yourself')
    }
    if (input.mode === 'retire') {
      this.#cancelRetire(target.id)
      await retireAgent(this.#ctx, target.id, 'release')
      return `${target.name} is retired; its history is kept.`
    }
    const released = await updateAgent(this.#ctx, target, { lead: null }, APPROVED)
    if (isAgentRefusal(released)) {
      throw new Error(released.error)
    }
    this.#cancelRetire(target.id)
    return `${target.name} left your team and stays as an agent of its own.`
  }

  get #ctx(): ServerContext {
    return this.#context()
  }

  #lead(from: string): StoredAgent {
    const agent = this.#ctx.agents.get(from)
    if (!agent) {
      throw new Error('only a named agent leads a team')
    }
    if (agent.lead !== undefined || agent.remoteLead !== undefined) {
      throw new Error('only a lead (an agent with no lead of its own) may create, change or remove agents; ask your lead')
    }
    return agent
  }

  #leadOf(from: string): void {
    this.#lead(from)
    if (this.#ctx.agents.members(from).length >= LEAD_MEMBERS_MAX) {
      throw new Error(`your team already has ${LEAD_MEMBERS_MAX} members; retire one first`)
    }
  }

  // The lead itself (no `ref`) or one of its own members, by id first, then by name; nothing else on the gateway.
  #teamAgent(from: string, ref: string | undefined): StoredAgent {
    const lead = this.#lead(from)
    if (ref === undefined) {
      return lead
    }
    const team = [lead, ...this.#ctx.agents.members(from)]
    const wanted = ref.toLowerCase()
    const named = (agent: { name: string }): boolean => agent.name.toLowerCase() === wanted
    const found = team.find((agent) => agent.id === ref) ?? team.find(named)
    if (found) {
      return found
    }
    const elsewhere = this.#ctx.agents.get(ref) ?? this.#ctx.agents.list().find(named)
    if (elsewhere) {
      throw new Error(`${elsewhere.name} is not on your team; you may change only yourself and your own members`)
    }
    throw new Error(`no agent named ${ref} on this gateway`)
  }

  #teamMember(from: string, id: string): StoredAgent {
    const lead = this.#lead(from)
    const found = [lead, ...this.#ctx.agents.members(from)].find((agent) => agent.id === id)
    if (!found) {
      throw new Error('that agent is no longer on your team; nothing was changed')
    }
    return found
  }

  // Run under the target's lock right before the write: what the card showed must still be what it changes.
  async #drift(from: string, proposal: AgentUpdateProposal, config: AgentConfigPatch): Promise<AgentRefusal | null> {
    const current = this.#ctx.agents.get(proposal.id)
    const lead = this.#ctx.agents.get(from)
    if (!lead || lead.lead !== undefined || lead.remoteLead !== undefined) {
      return { status: 409, error: 'you no longer lead a team; nothing was changed' }
    }
    if (current && current.id !== from && current.lead !== from) {
      return { status: 409, error: `${proposal.agent} is no longer on your team; nothing was changed` }
    }
    const drifted = (what: string): AgentRefusal => ({
      status: 409,
      error: `${proposal.agent} changed since the card was shown (${what}); nothing was changed. Call agent_update again.`,
    })
    if (!current) {
      return { status: 404, error: `${proposal.agent} is gone; nothing was changed` }
    }
    if (current.name !== proposal.agent) {
      return drifted(`it is now named ${current.name}`)
    }
    if (proposal.keep && current.temporary !== true) {
      return drifted('it is no longer temporary')
    }
    if (proposal.changes.length === 0) {
      return null
    }
    const preview = await previewSettings(this.#ctx, proposal.id, config, APPROVED)
    if (isAgentRefusal(preview)) {
      return preview
    }
    const seen = this.#seen.get(proposal)
    if (!seen) {
      return drifted('this card was not planned here')
    }
    const after = new Map(proposal.changes.map((change) => [change.setting, change.after]))
    const moved = AGENT_SETTING_KEYS.filter(
      (key) => preview.before[key] !== seen[key] || (after.has(key) && preview.after[key] !== after.get(key)),
    )
    return moved.length > 0 ? drifted(`${moved.join(', ')} moved`) : null
  }

  async #settingChanges(target: StoredAgent, input: AgentUpdateInput): Promise<{ changes: AgentSettingChange[]; before?: AgentConfig }> {
    const wanted = stripUndefined({
      cwd: input.cwd,
      profile: input.profile,
      model: input.model,
      reasoningEffort: input.reasoningEffort,
      permissionMode: input.permissionMode,
    })
    if (Object.keys(wanted).length === 0) {
      return { changes: [] }
    }
    if (wanted.cwd !== undefined && !isAbsolute(wanted.cwd)) {
      throw new Error('cwd must be an absolute path')
    }
    if (wanted.profile !== undefined) {
      this.#knownProfile(wanted.profile)
    }
    const preview = await previewSettings(this.#ctx, target.id, wanted, APPROVED)
    if (isAgentRefusal(preview)) {
      throw new Error(preview.error)
    }
    this.#checkModel(preview.after.profile, wanted.model)
    const changes = AGENT_SETTING_KEYS.filter((key) => preview.before[key] !== preview.after[key]).map((setting) => ({
      setting,
      ...(preview.before[setting] === undefined ? {} : { before: preview.before[setting] }),
      ...(preview.after[setting] === undefined ? {} : { after: preview.after[setting] }),
    }))
    return { changes, before: preview.before }
  }

  async profiles(from: string): Promise<string> {
    this.#lead(from)
    const own = this.#ctx.registry.get(from)?.info().profile
    const rows = this.#ctx.profiles.all().map((profile) => profileRow(this.#ctx.profiles.forResponse(profile), profile.name === own))
    return JSON.stringify(rows)
  }

  #knownProfile(name: string): ProfileInfo {
    const profile = this.#ctx.profiles.get(name)
    if (!profile) {
      const names = this.#ctx.profiles.all().map((p) => p.name)
      throw new Error(`unknown profile: ${name}; this gateway has ${names.join(', ')}. Call profiles_list for engines and models.`)
    }
    return profile
  }

  // Refuses a model its profile does not offer. A Claude account's own list (access-gated models) is known only once it
  // reported one, and a provider profile runs whatever its endpoint serves: neither refuses without a list to check.
  #checkModel(profileName: string | undefined, model: string | undefined): void {
    const id = model?.trim()
    if (!id || id === 'default') {
      return
    }
    const resolved = this.#ctx.factory.resolveProfile(profileName, undefined)
    const profile = resolved.ok ? resolved.profile : undefined
    if (!profile) {
      return
    }
    const engine = engineOf(profile)
    const checkable =
      engine === 'codex' || engine === 'gemini' || (engine === 'claude' && this.#ctx.profileModels.get(profile.name) !== undefined)
    const models = this.#ctx.profiles.forResponse(profile).models ?? []
    if (!checkable || models.length === 0 || models.some((m) => m.value !== 'default' && modelMatches(m, id))) {
      return
    }
    throw new Error(
      `profile ${profile.name} (${engine}) does not offer model ${id}; it offers ${modelIds(models).join(', ')}. ` +
        'Call profiles_list for every profile.',
    )
  }

  #memberRequest(from: string, proposal: AgentCreateProposal): Record<string, unknown> {
    const lead = this.#ctx.registry.get(from)
    if (!lead) {
      throw new Error('The lead session is no longer active.')
    }
    const config = {
      cwd: proposal.cwd,
      profile: proposal.profile,
      model: proposal.model,
      reasoningEffort: proposal.reasoningEffort,
      permissionMode: proposal.permissionMode,
    }
    return { ...requestFromConfig(config, proposal.prompt), scope: lead.info().scope }
  }

  #vet(from: string, proposal: AgentCreateProposal): void {
    const draft = this.#ctx.agents.draft({ name: proposal.name, config: {}, lead: from, temporary: proposal.temporary })
    if (isAgentRefusal(draft)) {
      throw new Error(draft.error)
    }
    const request = this.#memberRequest(from, proposal)
    const vetted = vetCreateRequest(this.#ctx, request, APPROVED)
    if (!vetted.ok) {
      throw new Error(vetted.error)
    }
  }

  #retireWhenIdle(id: string): void {
    const runner = this.#ctx.registry.get(id)
    const retire = (): void => {
      this.#pending.delete(id)
      if (!this.#stillLeaving(id)) {
        this.#leaving.delete(id)
        return
      }
      const kept = async (): Promise<void> => {
        if (!this.#stillLeaving(id)) {
          throw new KeptOnTeam()
        }
      }
      retireAgent(this.#ctx, id, 'release', kept)
        .catch((error: unknown) => {
          if (!(error instanceof KeptOnTeam)) {
            this.#onError(new Error(`retiring ${id} after agent_done failed: ${errorMessage(error)}`), id)
          }
        })
        .finally(() => this.#leaving.delete(id))
    }
    // Asked outside a turn (a test, a stand-in engine), the idle it waits for has already happened.
    if (!runner || runner.info().status === 'idle') {
      const timer = setTimeout(retire, 0)
      this.#pending.set(id, () => clearTimeout(timer))
      return
    }
    const unsubscribe = this.#watchIdle(runner, () => {
      unsubscribe()
      retire()
    })
    this.#pending.set(id, unsubscribe)
  }

  // A member kept or released after its agent_done stays: the retirement it asked for no longer applies.
  #stillLeaving(id: string): boolean {
    const agent = this.#ctx.agents.get(id)
    return agent?.temporary === true && agent.lead !== undefined
  }

  #cancelRetire(id: string): void {
    this.#pending.get(id)?.()
    this.#pending.delete(id)
    this.#leaving.delete(id)
  }

  #watchIdle(runner: Runner, idle: () => void): () => void {
    let fired = false
    const unsubscribe = runner.subscribe((event) => {
      if (
        !fired &&
        event.type === 'status_changed' &&
        (event.status === 'idle' || event.status === 'closed' || event.status === 'failed')
      ) {
        fired = true
        setTimeout(idle, 0)
      }
    }, runner.info().lastSeq)
    return unsubscribe
  }
}

function updateText(proposal: AgentUpdateProposal): string {
  const name = proposal.name ?? proposal.agent
  const own = proposal.self ? 'your' : `${name}'s`
  const done = [
    ...(proposal.name ? [`renamed ${proposal.self ? 'you' : proposal.agent} to ${name}`] : []),
    ...(proposal.avatar ? [`changed ${own} avatar`] : []),
    ...(proposal.keep ? [`kept ${name} as a permanent member`] : []),
  ]
  const lines = done.length > 0 ? [`Done: ${done.join(', ')}.`] : []
  if (proposal.changes.length > 0) {
    const set = proposal.changes.map((change) => `${change.setting} ${change.after ?? '(default)'}`).join(', ')
    const now = proposal.self ? 'context_reset' : `peers_reset on ${name}`
    lines.push(`The person approved ${set}. It applies at ${own} next conversation; ${now} starts that now.`)
  }
  return lines.join(' ')
}

type ProfileRow = {
  name: string
  engine: string
  description?: string
  yours?: true
  available?: boolean
  unavailableReason?: string
  defaultModel?: string
  models: { id: string; name: string; efforts?: string[] }[]
}

function profileRow(profile: ProfileInfo, yours: boolean): ProfileRow {
  return {
    name: profile.name,
    engine: engineOf(profile),
    ...(profile.description ? { description: profile.description } : {}),
    ...(yours ? { yours: true as const } : {}),
    ...(profile.available === undefined ? {} : { available: profile.available }),
    ...(profile.unavailableReason ? { unavailableReason: profile.unavailableReason } : {}),
    ...(profile.defaultModel ? { defaultModel: profile.defaultModel } : {}),
    models: modelRows(profile.models ?? []),
  }
}

function modelRows(models: readonly ModelOption[]): ProfileRow['models'] {
  const seen = new Set<string>()
  const rows: ProfileRow['models'] = []
  for (const model of models) {
    const id = modelId(model)
    if (model.value === 'default' || seen.has(id)) {
      continue
    }
    seen.add(id)
    const efforts = model.reasoningEfforts && model.reasoningEfforts.length > 0 ? { efforts: [...model.reasoningEfforts] } : {}
    rows.push({ id, name: model.displayName, ...efforts })
  }
  return rows
}

function modelIds(models: readonly ModelOption[]): string[] {
  return modelRows(models).map((row) => row.id)
}

function modelId(model: ModelOption): string {
  return (model.resolvedModel ?? model.value).replace(/\[.*\]$/, '')
}
