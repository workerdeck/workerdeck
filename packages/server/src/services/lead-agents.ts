import { isAbsolute } from 'node:path'
import type { AgentCreateInput, AgentDoneInput, AgentToolDirectory, Runner } from '@workerdeck/core'
import { LEAD_MEMBERS_MAX, agentHandoffText, errorMessage, type AgentCreateProposal, type AgentHandoff } from '@workerdeck/protocol'
import type { ServerContext } from '../context.ts'
import { engineOf } from '../lib/profile-env.ts'
import { vetCreateRequest } from '../routes/create-vet.ts'
import { createNamedSession, requestFromConfig, retireAgent } from '../routes/named-sessions.ts'
import { isAgentRefusal } from './agents.ts'
import type { AuthContext } from './auth.ts'

// A person allowed the card, and only an operator may (`proposalRefusal`), so the create runs as one.
const APPROVED: AuthContext = { ok: true, operator: true }

export type LeadAgentOptions = { onError?: (error: unknown, sessionId: string) => void }

// `agent_create` and `agent_done` behind the gateway: a lead creates its own members, a temporary member reports and
// retires once the turn that reported ends.
export class LeadAgentService implements AgentToolDirectory {
  readonly #context: () => ServerContext
  readonly #onError: (error: unknown, sessionId: string) => void
  readonly #leaving = new Set<string>()

  constructor(context: () => ServerContext, options: LeadAgentOptions = {}) {
    this.#context = context
    this.#onError = options.onError ?? (() => {})
  }

  async plan(from: string, input: AgentCreateInput): Promise<AgentCreateProposal> {
    this.#leadOf(from)
    const leadInfo = this.#ctx.registry.get(from)?.info()
    const profileName = input.profile ?? leadInfo?.profile
    const profile = profileName === undefined ? undefined : this.#ctx.profiles.get(profileName)
    if (profileName !== undefined && !profile) {
      throw new Error(`unknown profile: ${profileName}`)
    }
    const sameProfile = profileName === leadInfo?.profile
    const cwd = input.cwd ?? leadInfo?.cwd
    if (!cwd || !isAbsolute(cwd)) {
      throw new Error('cwd must be an absolute path')
    }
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
    const config = {
      cwd: proposal.cwd,
      profile: proposal.profile,
      model: proposal.model,
      reasoningEffort: proposal.reasoningEffort,
      permissionMode: proposal.permissionMode,
    }
    const created = await createNamedSession(
      this.#ctx,
      { name: proposal.name, config: {}, lead: from, temporary: proposal.temporary },
      requestFromConfig(config, proposal.prompt),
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

  get #ctx(): ServerContext {
    return this.#context()
  }

  #leadOf(from: string): void {
    const agent = this.#ctx.agents.get(from)
    if (!agent) {
      throw new Error('only a named agent may create agents')
    }
    if (agent.lead !== undefined || agent.remoteLead !== undefined) {
      throw new Error('only a lead (an agent with no lead of its own) may create agents; ask your lead')
    }
    if (this.#ctx.agents.members(from).length >= LEAD_MEMBERS_MAX) {
      throw new Error(`your team already has ${LEAD_MEMBERS_MAX} members; retire one first`)
    }
  }

  #vet(from: string, proposal: AgentCreateProposal): void {
    const draft = this.#ctx.agents.draft({ name: proposal.name, config: {}, lead: from, temporary: proposal.temporary })
    if (isAgentRefusal(draft)) {
      throw new Error(draft.error)
    }
    const request = requestFromConfig(
      {
        cwd: proposal.cwd,
        profile: proposal.profile,
        model: proposal.model,
        reasoningEffort: proposal.reasoningEffort,
        permissionMode: proposal.permissionMode,
      },
      proposal.prompt,
    )
    const vetted = vetCreateRequest(this.#ctx, request, APPROVED)
    if (!vetted.ok) {
      throw new Error(vetted.error)
    }
  }

  #retireWhenIdle(id: string): void {
    const runner = this.#ctx.registry.get(id)
    const retire = (): void => {
      retireAgent(this.#ctx, id, 'release')
        .catch((error: unknown) => this.#onError(new Error(`retiring ${id} after agent_done failed: ${errorMessage(error)}`), id))
        .finally(() => this.#leaving.delete(id))
    }
    // Asked outside a turn (a test, a stand-in engine), the idle it waits for has already happened.
    if (!runner || runner.info().status === 'idle') {
      setTimeout(retire, 0)
      return
    }
    const unsubscribe = this.#watchIdle(runner, () => {
      unsubscribe()
      retire()
    })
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
