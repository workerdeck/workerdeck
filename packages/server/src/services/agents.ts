import { createHash, randomUUID } from 'node:crypto'
import {
  AGENT_SLEEP_AFTER_MS_DEFAULT,
  agentRef,
  EXPOSURES,
  INSTRUCTION_SCOPES,
  isExposure,
  isInstructionScope,
  projectSwatch,
  rollFace,
  type AgentConfig,
  type AgentInfo,
  type InstructionScope,
  type RetiredAgentInfo,
  type SessionInfo,
  type UpdateAgentRequest,
} from '@workerdeck/protocol'
import { parseRelayPeerId, type RelayAgentEntry } from '@workerdeck/relay-client'
import { AGENT_SCHEMA, type AgentStore, type StoredAgent } from './agent-store.ts'

export type AgentServiceOptions = {
  store: AgentStore
  sleepAfterMs?: number
  // The exact model an agent with this config runs; a config is stored with it, never a short name or none.
  modelOf?: (config: AgentConfig) => string | undefined
  // This gateway's relay name: a lead id qualified with it is local.
  gateway?: string
  now?: () => number
}

export type AgentRefusal = { status: number; error: string }

export type RetireOutcome = { retired: StoredAgent[]; released: StoredAgent[] }

export type RemoteJoin = Required<Pick<StoredAgent, 'lead' | 'remoteLead'>>

export type AgentMutation = (current: StoredAgent) => StoredAgent | AgentRefusal

export type UpdateOptions = {
  joined?: RemoteJoin
  onLeadChanged?: (previous: StoredAgent) => void
  // `lead: null` also cancels a join in progress; its lead's acceptance, if any, is then withdrawn with a leave.
  onJoinCancelled?: (lead: string, op: string) => void
}

// `restored`: read back from the store at hydrate, so no request in this process is waiting on it.
type JoinReservation = { lead: string; name: string; op: string; restored?: boolean }

export type RosterMember = { id: string; name: string }

// Whether a cached, fresh roster of a lead on another gateway lists this member (`TeamLinks` holds the rosters).
export type RosterCheck = (lead: string, member: string) => boolean

const NAMES = [
  'Atlas',
  'Juno',
  'Pip',
  'Rook',
  'Marlow',
  'Orbit',
  'Fern',
  'Quill',
  'Sable',
  'Wren',
  'Ember',
  'Moss',
  'Nova',
  'Otto',
  'Pike',
  'Rune',
  'Sage',
  'Tansy',
  'Vale',
  'Yarrow',
  'Basil',
  'Cedar',
  'Dune',
  'Flint',
  'Hazel',
  'Iris',
  'Kestrel',
  'Lark',
  'Maple',
  'Nettle',
  'Onyx',
  'Piper',
  'Reed',
  'Sorrel',
  'Thistle',
  'Umber',
  'Willow',
  'Zephyr',
]
const MAX_NAME = 64
const CONFIG_KEYS: readonly (keyof AgentConfig)[] = [
  'cwd',
  'profile',
  'model',
  'reasoningEffort',
  'permissionMode',
  'instructionScope',
  'agentContextReset',
  'sleepAfterMs',
]

export class AgentService {
  #store: AgentStore
  #sleepAfterMs: number
  #modelOf: (config: AgentConfig) => string | undefined
  #gateway: string | undefined
  #now: () => number
  #agents = new Map<string, StoredAgent>()
  #joining = new Map<string, JoinReservation>()
  #retired = new Set<string>()
  #tombstones = new Map<string, StoredAgent>()
  #frozen = new Set<string>()
  #queue: Promise<unknown> = Promise.resolve()
  #closed = false
  #hydrated = false
  #rosterCheck: RosterCheck = () => false
  #listeners = new Set<() => void>()

  constructor(options: AgentServiceOptions) {
    this.#store = options.store
    this.#sleepAfterMs = options.sleepAfterMs ?? AGENT_SLEEP_AFTER_MS_DEFAULT
    this.#modelOf = options.modelOf ?? ((config) => config.model)
    this.#gateway = options.gateway
    this.#now = options.now ?? Date.now
  }

  // A record from a newer schema is loaded but never written.
  async hydrate(): Promise<void> {
    const stored = await this.#store.list()
    this.#frozen = new Set()
    this.#joining = new Map()
    const agents = new Map<string, StoredAgent>()
    this.#tombstones = new Map()
    for (const agent of stored) {
      if ((agent.schema ?? 0) > AGENT_SCHEMA) {
        this.#frozen.add(agent.id)
        agents.set(agent.id, agent)
        continue
      }
      if (agent.retiredAt !== undefined) {
        this.#tombstones.set(agent.id, agent)
        continue
      }
      agents.set(agent.id, agent)
      if (agent.pendingJoin && this.#gateway !== undefined) {
        this.#joining.set(agent.id, { lead: agent.pendingJoin.lead, name: agent.name, op: agent.pendingJoin.op, restored: true })
      }
    }
    this.#agents = agents
    this.#hydrated = true
  }

  // Until the store is read, this gateway knows no agent, and must not answer another gateway as if it knew them all.
  hydrated(): boolean {
    return this.#hydrated
  }

  useRosters(check: RosterCheck): void {
    this.#rosterCheck = check
  }

  // Called after every committed write; `TeamLinks` uses it to send a changed roster without waiting for its timer.
  onWrite(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  frozen(id: string): boolean {
    return this.#frozen.has(id)
  }

  close(): Promise<void> {
    this.#closed = true
    return this.#queue.then(() => {})
  }

  list(): AgentInfo[] {
    return [...this.#agents.values()].map((agent) => this.public(agent))
  }

  get(id: string): StoredAgent | undefined {
    return this.#agents.get(id)
  }

  tombstone(id: string): StoredAgent | undefined {
    return this.#tombstones.get(id)
  }

  tombstones(): StoredAgent[] {
    return [...this.#tombstones.values()]
  }

  // The history rows come from the session record, which the caller reads: the tombstone holds the identity only.
  retiredInfo(agent: StoredAgent, conversations: RetiredAgentInfo['conversations'] = []): RetiredAgentInfo {
    return {
      id: agent.id,
      name: agent.name,
      ...(agent.face === undefined ? {} : { face: agent.face }),
      retiredAt: agent.retiredAt ?? agent.updatedAt,
      conversations,
    }
  }

  // Rows a session record must back.
  indexed(): StoredAgent[] {
    return [...this.#agents.values()].filter((agent) => !this.#frozen.has(agent.id))
  }

  decorate(info: SessionInfo): SessionInfo {
    const agent = this.#agents.get(info.id)
    if (!agent) {
      return info
    }
    const remote = this.remoteGateway(agent.lead)
    const leadName = agent.lead === undefined ? undefined : remote ? agent.remoteLead?.name : this.#agents.get(agent.lead)?.name
    const ref = agentRef(this.public(agent), { leadName, leadGateway: remote, leads: this.hasMembers(agent.id) })
    if ((info.conversation ?? 1) > 1) {
      ref.conversation = info.conversation
    }
    return { ...info, agent: ref }
  }

  // The gateway a lead id names when it is not this one; undefined for a local or absent lead.
  remoteGateway(lead: string | undefined): string | undefined {
    const target = lead === undefined ? undefined : parseRelayPeerId(lead)
    return target && target.gateway !== this.#gateway ? target.gateway : undefined
  }

  localId(id: string): string {
    const target = parseRelayPeerId(id)
    return target && target.gateway === this.#gateway ? target.id : id
  }

  // A member is published to the relay only when its team spans gateways; the relay's team rule then decides who sees it.
  spansGateways(agent: StoredAgent): boolean {
    if (agent.lead === undefined) {
      return false
    }
    if (this.remoteGateway(agent.lead)) {
      return true
    }
    return acceptedRemote(this.#agents.get(agent.lead)).length > 0
  }

  relayAgent(sessionId: string): RelayAgentEntry | undefined {
    const agent = this.#agents.get(sessionId)
    if (!agent || this.#frozen.has(agent.id)) {
      return undefined
    }
    const entry: RelayAgentEntry = { id: agent.id, name: agent.name }
    if (agent.lead !== undefined) {
      entry.lead = agent.lead
    }
    if (agent.order !== undefined) {
      entry.order = agent.order
    }
    const accepts = acceptedRemote(agent).map((member) => member.agent)
    if (accepts.length > 0) {
      entry.accepts = accepts
    }
    return entry
  }

  // Whether this gateway's records allow a remote agent's claims: its id names the gateway it came from, a claim to be a
  // member of a lead here needs that lead's accepted entry, and a claim to a lead on a third gateway needs that lead's
  // fresh roster, held here because an agent of this gateway is bound to the same lead.
  vouches(ref: { id: string; lead?: string }, gateway: string, owner?: string): boolean {
    if (gateway === this.#gateway || parseRelayPeerId(ref.id)?.gateway !== gateway) {
      return false
    }
    if (ref.lead === undefined) {
      return true
    }
    const lead = parseRelayPeerId(ref.lead)
    if (!lead) {
      return false
    }
    if (lead.gateway !== this.#gateway) {
      return this.#rosterCheck(ref.lead, ref.id)
    }
    const record = this.#agents.get(lead.id)
    return (
      record?.lead === undefined &&
      acceptedRemote(record).some(
        (member) => member.agent === ref.id && (member.owner === undefined || owner === undefined || member.owner === owner),
      )
    )
  }

  instructionScopeFor(sessionId: string | undefined): InstructionScope | undefined {
    return sessionId === undefined ? undefined : this.#agents.get(sessionId)?.config.instructionScope
  }

  sleepAfterFor(sessionId: string): number | undefined {
    const agent = this.#agents.get(sessionId)
    return agent ? (agent.config.sleepAfterMs ?? this.#sleepAfterMs) : undefined
  }

  // The lead's members as its roster lists them: local members and accepted remote ones, qualified, ordered by id.
  rosterMembers(leadId: string): RosterMember[] {
    const lead = this.#agents.get(leadId)
    if (!lead || lead.lead !== undefined || this.#gateway === undefined) {
      return []
    }
    const local = this.members(leadId).map((member) => ({ id: `${this.#gateway}:${member.id}`, name: member.name }))
    const remote = acceptedRemote(lead).map((member) => ({ id: member.agent, name: member.name ?? member.agent }))
    return [...local, ...remote].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }

  rosterDigest(leadId: string): string {
    return createHash('sha1')
      .update(JSON.stringify(this.rosterMembers(leadId)))
      .digest('hex')
  }

  public(agent: StoredAgent): AgentInfo {
    const { avatarSeed: _seed, schema: _schema, pendingJoin: _pending, roster: _roster, retiredAt: _retired, ...rest } = agent
    return rest
  }

  #withModel(config: AgentConfig): AgentConfig {
    const model = this.#modelOf(config)
    return model === undefined ? config : { ...config, model }
  }

  draft(input: {
    id?: string
    name?: unknown
    config?: unknown
    lead?: unknown
  }): StoredAgent | AgentRefusal {
    const read = readConfig(input.config)
    if ('error' in read) {
      return read
    }
    const config = this.#withModel(read)
    const name = input.name === undefined ? this.#suggestName() : readName(input.name)
    if (typeof name !== 'string') {
      return name
    }
    const taken = this.nameRefusal(name)
    if (taken) {
      return taken
    }
    const id = input.id ?? randomUUID()
    const at = this.#now()
    const agent: StoredAgent = {
      id,
      schema: AGENT_SCHEMA,
      name,
      createdAt: at,
      updatedAt: at,
      avatarSeed: id,
      face: rollFace(id, projectSwatch(config.cwd ?? id)),
      config,
    }
    if (input.lead !== undefined && input.lead !== null) {
      if (typeof input.lead !== 'string') {
        return { status: 400, error: 'lead must be an agent id' }
      }
      const leadId = this.localId(input.lead)
      const refused = this.leadRefusal(agent, leadId)
      if (refused) {
        return refused
      }
      // A lead on another gateway is set by the caller once the relay has answered the join.
      if (!this.remoteGateway(leadId)) {
        agent.lead = leadId
      }
    }
    return agent
  }

  create(agent: StoredAgent, joined?: RemoteJoin): Promise<StoredAgent | AgentRefusal> {
    return this.#transition(async () => {
      if (this.#agents.has(agent.id) || this.#retired.has(agent.id) || this.#tombstones.has(agent.id)) {
        return { status: 409, error: `agent ${agent.id} already exists` }
      }
      const taken = this.nameRefusal(agent.name)
      if (taken) {
        return taken
      }
      const next: StoredAgent = { ...agent }
      if (joined) {
        if (!this.#holdsJoin(agent.id, joined)) {
          return { status: 409, error: `${agent.name} is no longer joining that team` }
        }
        next.lead = joined.lead
        next.remoteLead = joined.remoteLead
        delete next.pendingJoin
      } else if (next.lead !== undefined) {
        const refused = this.leadRefusal(next, next.lead)
        if (refused) {
          return refused
        }
      }
      return this.#write(next)
    })
  }

  patch(id: string, mutate: AgentMutation): Promise<StoredAgent | AgentRefusal> {
    return this.#transition(async () => {
      const current = this.#agents.get(id)
      if (!current) {
        return { status: 404, error: `no such agent: ${id}` }
      }
      if (this.#frozen.has(id)) {
        return { status: 409, error: `${current.name} was written by a newer WorkerDeck; this one leaves it as it is` }
      }
      const next = mutate(current)
      if (isAgentRefusal(next) || next === current) {
        return next
      }
      return this.#write(next)
    })
  }

  // Startup reconciliation: an index row whose session record is gone names nothing and leaves the index.
  drop(ids: readonly string[]): Promise<void> {
    return this.#transition(async () => {
      const gone = ids.filter((id) => this.#agents.has(id) && !this.#frozen.has(id))
      if (gone.length === 0) {
        return
      }
      await this.#apply([], gone)
      for (const id of gone) {
        this.#agents.delete(id)
        this.#joining.delete(id)
      }
      this.#changed()
    })
  }

  hasMembers(id: string): boolean {
    if (acceptedRemote(this.#agents.get(id)).length > 0) {
      return true
    }
    for (const agent of this.#agents.values()) {
      if (agent.lead === id) {
        return true
      }
    }
    return false
  }

  members(id: string): StoredAgent[] {
    return [...this.#agents.values()].filter((agent) => agent.lead === id).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  }

  // Teams are one level deep: a lead cannot join a team and a member cannot lead one. A remote lead is the lead's
  // gateway's to accept or refuse.
  leadRefusal(mover: StoredAgent, leadId: string): AgentRefusal | null {
    if (leadId === mover.id) {
      return { status: 409, error: 'an agent cannot lead its own team' }
    }
    if ((mover.remoteMembers ?? []).some((member) => member.state === 'unconfirmed')) {
      return { status: 409, error: `${mover.name} has team members waiting to be confirmed` }
    }
    if (this.remoteGateway(leadId)) {
      if (this.hasMembers(mover.id)) {
        return { status: 409, error: `${mover.name} leads a team; teams are one level deep` }
      }
      if (this.pendingInvites(mover).length > 0) {
        return { status: 409, error: `${mover.name} has open team invitations; withdraw them first` }
      }
      return null
    }
    const lead = this.#agents.get(leadId)
    if (!lead) {
      return { status: 404, error: `no such agent: ${leadId}` }
    }
    if (lead.lead !== undefined) {
      return { status: 409, error: `${lead.name} is a member of a team; teams are one level deep` }
    }
    if (this.#joining.has(lead.id)) {
      return { status: 409, error: `${lead.name} is joining a team` }
    }
    if (this.hasMembers(mover.id)) {
      return { status: 409, error: `${mover.name} leads a team; teams are one level deep` }
    }
    return null
  }

  joiningLead(id: string): string | undefined {
    return this.#joining.get(id)?.lead
  }

  joiningName(id: string): string | undefined {
    return this.#joining.get(id)?.name
  }

  joiningOp(id: string): string | undefined {
    return this.#joining.get(id)?.op
  }

  // Joins read back from the store at hydrate: `TeamLinks` asks their leads whether they accepted and commits or drops.
  restoredJoins(): Array<{ id: string; lead: string; op: string }> {
    return [...this.#joining].flatMap(([id, join]) => (join.restored ? [{ id, lead: join.lead, op: join.op }] : []))
  }

  // One slot per agent, written to the store with the agent's record (a draft has none, and a crashed create has no
  // agent to commit), so a restart cannot open a second join while the lead may have accepted the first.
  reserveJoin(mover: StoredAgent, lead: string): Promise<{ op: string } | AgentRefusal> {
    return this.#transition(async () => {
      if (this.#retired.has(mover.id)) {
        return { status: 404, error: `no such agent: ${mover.id}` }
      }
      if (this.#frozen.has(mover.id)) {
        return { status: 409, error: `${mover.name} was written by a newer WorkerDeck; this one leaves it as it is` }
      }
      if (this.#joining.has(mover.id)) {
        return { status: 409, error: `${mover.name} is already joining a team` }
      }
      const stored = this.#agents.get(mover.id)
      const current = stored ?? mover
      const refused = this.leadRefusal(current, lead)
      if (refused) {
        return refused
      }
      const op = randomUUID()
      if (stored) {
        await this.#write({ ...stored, pendingJoin: { op, lead, at: this.#now() } })
      }
      this.#joining.set(mover.id, { lead, name: current.name, op })
      return { op }
    })
  }

  releaseJoin(id: string, op: string): Promise<void> {
    if (this.#joining.get(id)?.op !== op) {
      return Promise.resolve()
    }
    this.#joining.delete(id)
    return this.#transition(async () => {
      const current = this.#agents.get(id)
      if (current?.pendingJoin?.op === op && !this.#frozen.has(id)) {
        const { pendingJoin: _pending, ...rest } = current
        await this.#write(rest)
      }
    }).catch(() => {})
  }

  pendingInvites(agent: StoredAgent): NonNullable<StoredAgent['remoteMembers']> {
    const now = this.#now()
    return (agent.remoteMembers ?? []).filter((member) => member.state === 'invited' && (member.expiresAt ?? Infinity) > now)
  }

  // The write `update` would make, with no write and no side effect: a caller validates a whole patch before any of it lands.
  previewUpdate(id: string, patch: UpdateAgentRequest, joined?: RemoteJoin): AgentRefusal | null {
    const current = this.#agents.get(id)
    if (!current) {
      return { status: 404, error: `no such agent: ${id}` }
    }
    if (this.#frozen.has(id)) {
      return { status: 409, error: `${current.name} was written by a newer WorkerDeck; this one leaves it as it is` }
    }
    const outcome = this.#updated(current, patch, joined)
    return isAgentRefusal(outcome) ? outcome : null
  }

  // A lead on another gateway is only ever written with the relay's answer in hand (`joined`), never from a bare patch.
  update(id: string, patch: UpdateAgentRequest, options: UpdateOptions = {}): Promise<StoredAgent | AgentRefusal> {
    let previous: StoredAgent | undefined
    let cancelled: JoinReservation | undefined
    const updated = this.patch(id, (agent) => {
      previous = agent
      const outcome = this.#updated(agent, patch, options.joined)
      if (isAgentRefusal(outcome)) {
        return outcome
      }
      cancelled = outcome.cancelled
      if (cancelled) {
        this.#joining.delete(id)
      }
      return outcome.next
    })
    return updated.then((result) => {
      if (!isAgentRefusal(result) && previous && result.lead !== previous.lead) {
        options.onLeadChanged?.(previous)
      }
      if (!isAgentRefusal(result) && cancelled) {
        options.onJoinCancelled?.(cancelled.lead, cancelled.op)
      }
      return result
    })
  }

  #updated(
    agent: StoredAgent,
    patch: UpdateAgentRequest,
    joined: RemoteJoin | undefined,
  ): { next: StoredAgent; cancelled?: JoinReservation } | AgentRefusal {
    let cancelled: JoinReservation | undefined
    const next: StoredAgent = { ...agent }
    if (patch.name !== undefined) {
      const name = readName(patch.name)
      if (typeof name !== 'string') {
        return name
      }
      const taken = this.nameRefusal(name, agent.id)
      if (taken) {
        return taken
      }
      next.name = name
    }
    if (patch.config !== undefined) {
      if (!isRecord(patch.config)) {
        return { status: 400, error: 'config must be an object' }
      }
      const merged: Record<string, unknown> = { ...agent.config, ...patch.config }
      for (const key of Object.keys(merged)) {
        if (merged[key] === null) {
          delete merged[key]
        }
      }
      const config = readConfig(merged)
      if ('error' in config) {
        return config
      }
      next.config = this.#withModel(config)
    }
    if (patch.lead !== undefined && patch.lead !== null && this.#joining.has(agent.id) && joined === undefined) {
      return { status: 409, error: `${agent.name} is joining a team` }
    }
    if (patch.lead === null) {
      cancelled = this.#joining.get(agent.id)
      delete next.pendingJoin
      delete next.lead
      delete next.remoteLead
    } else if (patch.lead !== undefined) {
      if (typeof patch.lead !== 'string') {
        return { status: 400, error: 'lead must be an agent id or null' }
      }
      const leadId = this.localId(patch.lead)
      if (this.remoteGateway(leadId)) {
        if (joined?.lead !== leadId || !this.#holdsJoin(agent.id, joined)) {
          return { status: 409, error: 'a lead on another gateway is joined through the relay' }
        }
        if (this.hasMembers(agent.id)) {
          return { status: 409, error: `${agent.name} leads a team; teams are one level deep` }
        }
        next.lead = joined.lead
        next.remoteLead = joined.remoteLead
        delete next.pendingJoin
      } else {
        const refused = this.leadRefusal(next, leadId)
        if (refused) {
          return refused
        }
        next.lead = leadId
        delete next.remoteLead
      }
    }
    if (patch.exposure !== undefined) {
      if (!isExposure(patch.exposure)) {
        return { status: 400, error: `exposure must be one of ${EXPOSURES.join(', ')}` }
      }
      if (patch.exposure === 'off') {
        delete next.exposure
      } else {
        next.exposure = patch.exposure
      }
    }
    if (patch.order !== undefined) {
      if (typeof patch.order !== 'number' || !Number.isFinite(patch.order)) {
        return { status: 400, error: 'order must be a number' }
      }
      next.order = patch.order
    }
    return { next, cancelled }
  }

  retire(id: string, members: 'release' | 'retire'): Promise<RetireOutcome | AgentRefusal> {
    return this.#transition(async () => {
      const agent = this.#agents.get(id)
      if (!agent) {
        return { status: 404, error: `no such agent: ${id}` }
      }
      if (this.#frozen.has(id)) {
        return { status: 409, error: `${agent.name} was written by a newer WorkerDeck; this one leaves it as it is` }
      }
      const crew = this.members(id).filter((member) => !this.#frozen.has(member.id))
      const retired = [agent, ...(members === 'retire' ? crew : [])]
      const at = this.#now()
      const released =
        members === 'release' ? crew.map(({ lead: _lead, remoteLead: _remote, ...rest }) => ({ ...rest, updatedAt: at })) : []
      const tombstones = retired.map((gone) => tombstoneOf(gone, at))
      await this.#apply([...tombstones, ...released], [])
      for (const gone of retired) {
        this.#agents.delete(gone.id)
        this.#joining.delete(gone.id)
        this.#retired.add(gone.id)
      }
      for (const tombstone of tombstones) {
        this.#tombstones.set(tombstone.id, tombstone)
      }
      for (const member of released) {
        this.#agents.set(member.id, member)
      }
      this.#changed()
      return { retired, released }
    })
  }

  #holdsJoin(id: string, joined: RemoteJoin): boolean {
    const join = this.#joining.get(id)
    return join !== undefined && join.lead === joined.lead && join.op === joined.remoteLead.op
  }

  #changed(): void {
    for (const listener of this.#listeners) {
      listener()
    }
  }

  #transition<T>(step: () => T | Promise<T>): Promise<T> {
    const run = this.#queue.then(() => {
      if (this.#closed) {
        throw new Error('this gateway generation has ended; its agent store is closed')
      }
      return step()
    })
    this.#queue = run.catch(() => {})
    return run
  }

  async #write(agent: StoredAgent): Promise<StoredAgent> {
    const stored: StoredAgent = { ...agent, schema: AGENT_SCHEMA, updatedAt: this.#now() }
    await this.#apply([stored], [])
    this.#agents.set(stored.id, stored)
    this.#changed()
    return stored
  }

  async #apply(saves: StoredAgent[], deletes: string[]): Promise<void> {
    await this.#store.apply({ saves, deletes })
  }

  // Names address agents (`#` mentions, `peers_send`), so two on one gateway would make one unreachable by name.
  nameRefusal(name: string, self?: string): AgentRefusal | null {
    const wanted = name.toLowerCase()
    const holder = [...this.#agents.values()].find((agent) => agent.id !== self && agent.name.toLowerCase() === wanted)
    return holder ? { status: 409, error: `an agent named ${holder.name} already exists on this gateway` } : null
  }

  freeName(base: string): string {
    const taken = new Set([...this.#agents.values()].map((agent) => agent.name.toLowerCase()))
    if (!taken.has(base.toLowerCase())) {
      return base
    }
    for (let n = 2; ; n++) {
      const name = `${base.slice(0, MAX_NAME - String(n).length - 1)} ${n}`
      if (!taken.has(name.toLowerCase())) {
        return name
      }
    }
  }

  #suggestName(): string {
    const taken = new Set([...this.#agents.values()].map((agent) => agent.name.toLowerCase()))
    const free = NAMES.find((name) => !taken.has(name.toLowerCase()))
    if (free) {
      return free
    }
    for (let n = 2; ; n++) {
      const name = `${NAMES[n % NAMES.length]} ${n}`
      if (!taken.has(name.toLowerCase())) {
        return name
      }
    }
  }
}

function tombstoneOf(agent: StoredAgent, at: number): StoredAgent {
  const { lead: _lead, remoteLead: _remote, remoteMembers: _members, pendingJoin: _join, roster: _roster, ...rest } = agent
  return { ...rest, schema: AGENT_SCHEMA, retiredAt: at, updatedAt: at }
}

function acceptedRemote(agent: StoredAgent | undefined): NonNullable<StoredAgent['remoteMembers']> {
  return (agent?.remoteMembers ?? []).filter((member) => member.state === 'accepted')
}

export function isAgentRefusal(value: unknown): value is AgentRefusal {
  return isRecord(value) && typeof value.status === 'number' && typeof value.error === 'string'
}

function readName(value: unknown): string | AgentRefusal {
  if (typeof value !== 'string' || value.trim() === '') {
    return { status: 400, error: 'name must be a non-empty string' }
  }
  const name = value.trim()
  return name.length > MAX_NAME ? { status: 400, error: `name is longer than ${MAX_NAME} characters` } : name
}

function readConfig(value: unknown): AgentConfig | AgentRefusal {
  if (value === undefined) {
    return {}
  }
  if (!isRecord(value)) {
    return { status: 400, error: 'config must be an object' }
  }
  const config: Record<string, unknown> = {}
  for (const key of CONFIG_KEYS) {
    if (value[key] !== undefined) {
      config[key] = value[key]
    }
  }
  for (const key of ['cwd', 'profile', 'model', 'reasoningEffort', 'permissionMode'] as const) {
    if (config[key] !== undefined && typeof config[key] !== 'string') {
      return { status: 400, error: `config.${key} must be a string` }
    }
  }
  if (config.instructionScope !== undefined && !isInstructionScope(config.instructionScope)) {
    return { status: 400, error: `config.instructionScope must be one of ${INSTRUCTION_SCOPES.join(', ')}` }
  }
  if (config.agentContextReset !== undefined && typeof config.agentContextReset !== 'boolean') {
    return { status: 400, error: 'config.agentContextReset must be a boolean' }
  }
  const sleep = config.sleepAfterMs
  if (sleep !== undefined && (typeof sleep !== 'number' || !Number.isFinite(sleep) || sleep < 0)) {
    return { status: 400, error: 'config.sleepAfterMs must be a non-negative number' }
  }
  return config as AgentConfig
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
