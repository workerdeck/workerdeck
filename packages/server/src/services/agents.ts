import { randomUUID } from 'node:crypto'
import {
  AGENT_SLEEP_AFTER_MS_DEFAULT,
  agentRef,
  EXPOSURES,
  INSTRUCTION_SCOPES,
  isExposure,
  AUTO_COMPACT,
  isAutoCompact,
  isInstructionScope,
  FACE_ANIMALS,
  FACE_SWATCHES,
  agentFaceError,
  fnv1a,
  projectSwatch,
  type AgentFace,
  type AgentConfig,
  type AgentInfo,
  type AutoCompact,
  type InstructionScope,
  type RetiredAgentInfo,
  type SessionInfo,
  type UpdateAgentRequest,
} from '@workerdeck/protocol'
import { AGENT_SCHEMA, type AgentStore, type StoredAgent } from './agent-store.ts'

export type AgentServiceOptions = {
  store: AgentStore
  projectOf?: (agent: StoredAgent, cwd?: string) => string
  sleepAfterMs?: number
  // The exact model an agent with this config runs; a config is stored with it, never a short name or none.
  modelOf?: (config: AgentConfig) => string | undefined
  now?: () => number
}

export type AgentRefusal = { status: number; error: string }

export type RetireOutcome = { retired: StoredAgent[]; released: StoredAgent[] }

export type AgentMutation = (current: StoredAgent) => StoredAgent | AgentRefusal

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
  'autoCompact',
  'agentContextReset',
  'contextNotices',
  'sleepAfterMs',
]

export class AgentService {
  #projectOf: NonNullable<AgentServiceOptions['projectOf']>
  #store: AgentStore
  #sleepAfterMs: number
  #modelOf: (config: AgentConfig) => string | undefined
  #now: () => number
  #agents = new Map<string, StoredAgent>()
  #retired = new Set<string>()
  #tombstones = new Map<string, StoredAgent>()
  #frozen = new Set<string>()
  #joining = new Set<string>()
  #queue: Promise<unknown> = Promise.resolve()
  #closed = false

  constructor(options: AgentServiceOptions) {
    this.#projectOf = options.projectOf ?? ((agent, cwd) => cwd ?? agent.config.cwd ?? '')
    this.#store = options.store
    this.#sleepAfterMs = options.sleepAfterMs ?? AGENT_SLEEP_AFTER_MS_DEFAULT
    this.#modelOf = options.modelOf ?? ((config) => config.model)
    this.#now = options.now ?? Date.now
  }

  // A record from a newer schema is loaded but never written.
  async hydrate(): Promise<void> {
    const stored = await this.#store.list()
    this.#frozen = new Set()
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
    }
    this.#agents = agents
  }

  async migrateFaces(): Promise<void> {
    const agents = new Map(this.#agents)
    const saves: StoredAgent[] = []
    for (const id of [...agents.keys(), ...this.#tombstones.keys()].sort()) {
      const records = agents.has(id) ? agents : this.#tombstones
      const agent = records.get(id)!
      if (!this.#frozen.has(id) && agentFaceError(agent.face)) {
        const updated = { ...agent, face: this.assignFace(agent, agent.avatarSeed ?? id, undefined, agents) }
        records.set(id, updated)
        saves.push(updated)
      }
    }
    if (saves.length) {
      await this.#apply(saves, [])
    }
    this.#agents = agents
  }

  assignFace(agent: StoredAgent, seed: string, cwd?: string, agents = this.#agents): AgentFace {
    const project = this.#projectOf(agent, cwd)
    const animals = new Set<string>()
    const colors = new Set<string>()
    for (const peer of agents.values()) {
      if (peer.id !== agent.id && peer.face && !agentFaceError(peer.face) && this.#projectOf(peer) === project) {
        animals.add(peer.face.animal)
        colors.add(peer.face.color ?? projectSwatch(project))
      }
    }
    return { v: 2, animal: available(FACE_ANIMALS, seed, animals), color: available(FACE_SWATCHES, `color:${seed}`, colors) }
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
      ...(agent.temporary ? { temporary: true as const } : {}),
      ...(agent.handoff === undefined ? {} : { handoff: agent.handoff }),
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
    const leadName = agent.lead === undefined ? undefined : this.#agents.get(agent.lead)?.name
    const ref = agentRef(this.public(agent), { leadName, leads: this.hasMembers(agent.id) })
    if ((info.conversation ?? 1) > 1) {
      ref.conversation = info.conversation
    }
    return { ...info, agent: ref }
  }

  instructionScopeFor(sessionId: string | undefined): InstructionScope | undefined {
    return sessionId === undefined ? undefined : this.#agents.get(sessionId)?.config.instructionScope
  }

  autoCompactFor(sessionId: string | undefined): AutoCompact | undefined {
    return sessionId === undefined ? undefined : this.#agents.get(sessionId)?.config.autoCompact
  }

  // Undefined sends nothing: not an agent, or its switch is off. `lead` is who a member hands over to.
  contextNoticesFor(sessionId: string | undefined): { lead?: string } | undefined {
    const agent = sessionId === undefined ? undefined : this.#agents.get(sessionId)
    if (!agent || agent.config.contextNotices === false) {
      return undefined
    }
    const lead = agent.lead === undefined ? agent.remoteLead?.name : this.#agents.get(agent.lead)?.name
    return lead === undefined ? {} : { lead }
  }

  sleepAfterFor(sessionId: string): number | undefined {
    const agent = this.#agents.get(sessionId)
    return agent ? (agent.config.sleepAfterMs ?? this.#sleepAfterMs) : undefined
  }

  public(agent: StoredAgent): AgentInfo {
    const { avatarSeed: _seed, schema: _schema, retiredAt: _retired, leadOp: _leadOp, handoff: _handoff, ...rest } = agent
    return rest
  }

  #withModel(config: AgentConfig): AgentConfig {
    const model = this.#modelOf(config)
    return model === undefined ? config : { ...config, model }
  }

  draft(input: { id?: string; name?: unknown; config?: unknown; lead?: unknown; temporary?: boolean }): StoredAgent | AgentRefusal {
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
      config,
    }
    if (input.lead !== undefined && input.lead !== null) {
      if (typeof input.lead !== 'string') {
        return { status: 400, error: 'lead must be an agent id' }
      }
      if (input.lead.includes(':')) {
        return { status: 409, error: 'create the agent first, then join its team on the paired gateway' }
      }
      const refused = this.leadRefusal(agent, input.lead)
      if (refused) {
        return refused
      }
      agent.lead = input.lead
    }
    if (input.temporary === true) {
      if (agent.lead === undefined) {
        return { status: 400, error: 'a temporary agent needs a lead' }
      }
      agent.temporary = true
    }
    return agent
  }

  create(agent: StoredAgent, cwd?: string): Promise<StoredAgent | AgentRefusal> {
    return this.#transition(async () => {
      if (this.#agents.has(agent.id) || this.#retired.has(agent.id) || this.#tombstones.has(agent.id)) {
        return { status: 409, error: `agent ${agent.id} already exists` }
      }
      const taken = this.nameRefusal(agent.name)
      if (taken) {
        return taken
      }
      const next: StoredAgent = { ...agent, face: this.assignFace(agent, agent.avatarSeed ?? agent.id, cwd) }
      if (next.lead !== undefined) {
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
      }
    })
  }

  // An agent asking a paired gateway to join a team there: until the answer, it neither joins nor is joined here.
  reserveJoining(id: string): boolean {
    if (this.#joining.has(id)) {
      return false
    }
    this.#joining.add(id)
    return true
  }

  releaseJoining(id: string): void {
    this.#joining.delete(id)
  }

  joining(id: string): boolean {
    return this.#joining.has(id)
  }

  hasMembers(id: string): boolean {
    if ((this.#agents.get(id)?.remoteMembers?.length ?? 0) > 0) {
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

  // Teams are one level deep: a lead cannot join a team and a member cannot lead one. A qualified lead
  // (`gatewayId:agentId`) lives on a paired gateway, which answered for it when the join went through.
  leadRefusal(mover: StoredAgent, leadId: string): AgentRefusal | null {
    if (leadId === mover.id) {
      return { status: 409, error: 'an agent cannot lead its own team' }
    }
    if (this.#joining.has(mover.id)) {
      return { status: 409, error: `${mover.name} is joining a team on a paired gateway; try again in a moment` }
    }
    if (leadId.includes(':')) {
      return this.hasMembers(mover.id) ? { status: 409, error: `${mover.name} leads a team; teams are one level deep` } : null
    }
    if (this.#joining.has(leadId)) {
      return {
        status: 409,
        error: `${this.#agents.get(leadId)?.name ?? leadId} is joining a team on a paired gateway; teams are one level deep`,
      }
    }
    const lead = this.#agents.get(leadId)
    if (!lead) {
      return { status: 404, error: `no such agent: ${leadId}` }
    }
    if (lead.lead !== undefined) {
      return { status: 409, error: `${lead.name} is a member of a team; teams are one level deep` }
    }
    if (this.hasMembers(mover.id)) {
      return { status: 409, error: `${mover.name} leads a team; teams are one level deep` }
    }
    return null
  }

  // The write `update` would make, with no write and no side effect: a caller validates a whole patch before any of it lands.
  previewUpdate(id: string, patch: UpdateAgentRequest): AgentRefusal | null {
    const current = this.#agents.get(id)
    if (!current) {
      return { status: 404, error: `no such agent: ${id}` }
    }
    if (this.#frozen.has(id)) {
      return { status: 409, error: `${current.name} was written by a newer WorkerDeck; this one leaves it as it is` }
    }
    const outcome = this.#updated(current, patch)
    return isAgentRefusal(outcome) ? outcome : null
  }

  update(id: string, patch: UpdateAgentRequest): Promise<StoredAgent | AgentRefusal> {
    return this.patch(id, (agent) => this.#updated(agent, patch))
  }

  #updated(agent: StoredAgent, patch: UpdateAgentRequest): StoredAgent | AgentRefusal {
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
    if (patch.temporary !== undefined) {
      if (patch.temporary !== false) {
        return { status: 400, error: 'temporary can only be cleared (false), which keeps the agent' }
      }
      delete next.temporary
    }
    if (patch.lead === null) {
      delete next.lead
      delete next.leadOp
      delete next.remoteLead
      delete next.temporary
    } else if (patch.lead !== undefined) {
      if (typeof patch.lead !== 'string') {
        return { status: 400, error: 'lead must be an agent id or null' }
      }
      const refused = this.leadRefusal(next, patch.lead)
      if (refused) {
        return refused
      }
      next.lead = patch.lead
      delete next.leadOp
      delete next.remoteLead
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
    return next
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
      const leaving = crew.filter((member) => members === 'retire' || member.temporary === true)
      const retired = [agent, ...leaving]
      const at = this.#now()
      const released = crew.filter((member) => !leaving.includes(member)).map(({ lead: _lead, ...rest }) => ({ ...rest, updatedAt: at }))
      const tombstones = retired.map((gone) => tombstoneOf(gone, at))
      await this.#apply([...tombstones, ...released], [])
      for (const gone of retired) {
        this.#agents.delete(gone.id)
        this.#retired.add(gone.id)
      }
      for (const tombstone of tombstones) {
        this.#tombstones.set(tombstone.id, tombstone)
      }
      for (const member of released) {
        this.#agents.set(member.id, member)
      }
      return { retired, released }
    })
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
  const { lead: _lead, leadOp: _leadOp, remoteLead: _far, remoteMembers: _members, ...rest } = agent
  return { ...rest, schema: AGENT_SCHEMA, retiredAt: at, updatedAt: at }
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
  if (config.autoCompact !== undefined && !isAutoCompact(config.autoCompact)) {
    return { status: 400, error: `config.autoCompact must be one of ${AUTO_COMPACT.join(', ')}` }
  }
  for (const key of ['agentContextReset', 'contextNotices'] as const) {
    if (config[key] !== undefined && typeof config[key] !== 'boolean') {
      return { status: 400, error: `config.${key} must be a boolean` }
    }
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

function available<T extends string>(values: readonly T[], seed: string, used: Set<string>): T {
  const start = fnv1a(seed) % values.length
  for (let offset = 0; offset < values.length; offset++) {
    const candidate = values[(start + offset) % values.length]!
    if (!used.has(candidate)) {
      return candidate
    }
  }
  return values[start]!
}
