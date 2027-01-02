import type { AgentFace, AvatarChoice } from './faces.ts'
import type { PermissionMode, SessionInfo } from './index.ts'
import type { RemoteLead, RemoteMember } from './mesh.ts'

export type AgentRef = {
  id: string
  name: string
  face?: AgentFace
  lead?: string
  team?: string
  // The name of the paired gateway a remote `lead` runs on, as last known.
  leadGateway?: string
  leads?: true
  order?: number
  exposure?: Exposure
  // Which conversation the agent is on, from 1: each restart ("New conversation") starts the next one.
  conversation?: number
  temporary?: true
}

export const INSTRUCTION_SCOPES = ['ancestors', 'cwd'] as const
export type InstructionScope = (typeof INSTRUCTION_SCOPES)[number]

export function isInstructionScope(value: unknown): value is InstructionScope {
  return value === 'ancestors' || value === 'cwd'
}

// Absent leaves the engine and its profile alone. Codex cannot turn it off: there `off` compacts as late as the model allows.
export const AUTO_COMPACT = ['on', 'off'] as const
export type AutoCompact = (typeof AUTO_COMPACT)[number]

export function isAutoCompact(value: unknown): value is AutoCompact {
  return value === 'on' || value === 'off'
}

// How far an agent reaches across paired gateways: `peek` lets peers there list and read it, `full` also lets them
// message it. Teammates reach each other whatever this says. Absent means `off`.
export const EXPOSURES = ['off', 'peek', 'full'] as const
export type Exposure = (typeof EXPOSURES)[number]

export function isExposure(value: unknown): value is Exposure {
  return value === 'off' || value === 'peek' || value === 'full'
}

export const EXPOSURE_LABELS: Record<Exposure, { label: string; hint: string }> = {
  off: { label: 'Not exposed', hint: 'Only this gateway and its teammates reach the agent' },
  peek: { label: 'Peek', hint: 'Paired gateways can list and read the agent' },
  full: { label: 'Full', hint: 'Paired gateways can list, read and message the agent' },
}

// Exposing an agent that runs without asking lets another gateway's peers drive it unattended.
export function exposureNeedsConfirm(exposure: Exposure, permissionMode: PermissionMode | undefined): boolean {
  return exposure === 'full' && (permissionMode === 'bypassPermissions' || permissionMode === 'dontAsk')
}

export function exposureConfirmText(name: string): string {
  return `${name} runs without asking for permission. Exposing it fully lets agents on paired gateways message it and have it act unattended.`
}

export type AgentConfig = {
  cwd?: string
  profile?: string
  model?: string
  reasoningEffort?: string
  permissionMode?: PermissionMode
  instructionScope?: InstructionScope
  autoCompact?: AutoCompact
  agentContextReset?: boolean
  // Whether the gateway tells the agent once at each context level how full its context is. Absent means on.
  contextNotices?: boolean
  sleepAfterMs?: number
}

export type AgentInfo = {
  id: string
  name: string
  createdAt: number
  updatedAt: number
  face?: AgentFace
  // The first message of a conversation a crash may have kept from the engine; the user sends it again or dismisses it.
  undelivered?: string
  // The new conversation was committed but did not start; Retry start (`POST /sessions/:id/conversations/retry`) starts it.
  startFailed?: string
  config: AgentConfig
  lead?: string
  order?: number
  exposure?: Exposure
  remoteMembers?: RemoteMember[]
  remoteLead?: RemoteLead
  // A member its lead created for one task: it reports with `agent_done`, then retires. A person promotes it by clearing this.
  temporary?: true
}

// The identity a create or a PATCH names a session with; the session's own request carries cwd, profile and model.
export type SessionAgentRequest = {
  name?: string
  instructionScope?: InstructionScope
  sleepAfterMs?: number
  lead?: string
}

export type CreateAgentRequest = {
  name?: string
  config?: AgentConfig
  prompt?: string
  lead?: string
}

// `null` clears a key back to its default; an absent key keeps the stored value.
export type AgentConfigPatch = { [K in keyof AgentConfig]?: AgentConfig[K] | null }

export type UpdateAgentRequest = {
  name?: string
  config?: AgentConfigPatch
  lead?: string | null
  order?: number
  exposure?: Exposure
  temporary?: false
}

export type RetireAgentRequest = { members?: 'release' | 'retire'; expectedGeneration: number }

export type AgentsResponse = { agents: AgentInfo[] }

export type AgentResponse = { agent: AgentInfo; session?: SessionInfo }

export const AGENT_SLEEP_AFTER_MS_DEFAULT = 15 * 60_000

export function agentRef(agent: AgentInfo, team: { leadName?: string; leads?: boolean } = {}): AgentRef {
  const ref: AgentRef = { id: agent.id, name: agent.name }
  if (agent.face !== undefined) {
    ref.face = agent.face
  }
  if (agent.lead !== undefined) {
    ref.lead = agent.lead
    const leadName = team.leadName ?? agent.remoteLead?.name
    if (leadName !== undefined) {
      ref.team = leadName
    }
    if (agent.remoteLead !== undefined) {
      ref.leadGateway = agent.remoteLead.gateway
    }
  }
  if (team.leads) {
    ref.leads = true
  }
  if (agent.order !== undefined) {
    ref.order = agent.order
  }
  if (agent.temporary) {
    ref.temporary = true
  }
  if (agent.exposure !== undefined && agent.exposure !== 'off') {
    ref.exposure = agent.exposure
  }
  return ref
}

export function teamRole(agent: AgentRef | undefined): 'lead' | 'member' | undefined {
  return agent?.lead !== undefined ? 'member' : agent?.leads ? 'lead' : undefined
}

// The peers rule for teams: a member reaches its lead and teammates only, nobody outside a team reaches its members,
// and everything top-level reaches everything top-level. Sessions with no agent are top-level.
export function teamReaches(from: AgentRef | undefined, to: AgentRef | undefined): boolean {
  if (to?.lead !== undefined) {
    return from !== undefined && (from.id === to.lead || from.lead === to.lead)
  }
  if (from?.lead !== undefined) {
    return to !== undefined && to.id === from.lead
  }
  return true
}

function teamKey(agent: AgentRef | undefined): string | undefined {
  return agent?.lead ?? (agent?.leads ? agent.id : undefined)
}

export function sameTeam(from: AgentRef | undefined, to: AgentRef | undefined): boolean {
  const key = teamKey(from)
  return key !== undefined && key === teamKey(to)
}

export type PeerParty = { agent?: AgentRef }

export type PeerOps = { list: boolean; send: boolean; peek: boolean; reset: boolean }

const NO_OPS: PeerOps = { list: false, send: false, peek: false, reset: false }

// The team rule decides everything; only a lead resets its own member.
export function peerOps(from: PeerParty, to: PeerParty): PeerOps {
  if (!teamReaches(from.agent, to.agent)) {
    return NO_OPS
  }
  const reset = from.agent !== undefined && to.agent?.lead !== undefined && to.agent.lead === from.agent.id
  return { list: true, send: true, peek: true, reset }
}

// Qualifies an agent ref's ids with its gateway, so local and remote refs compare in `teamReaches`. A qualified id
// (`gateway:agentId`) is left as it is; local agent ids are UUIDs and never contain a colon.
export function qualifyAgent(ref: AgentRef | undefined, gateway: string): AgentRef | undefined {
  if (ref === undefined) {
    return undefined
  }
  const qualify = (id: string) => (id.includes(':') ? id : `${gateway}:${id}`)
  return { ...ref, id: qualify(ref.id), ...(ref.lead !== undefined ? { lead: qualify(ref.lead) } : {}) }
}

// A lead's own team members, created through `agent_create` behind a card a person answers. Engine follows the profile.
export const AGENT_CREATE_TOOL = 'agent_create'
export const AGENT_DONE_TOOL = 'agent_done'
// A lead edits itself or its own members: name, avatar and keep apply at once, the engine settings behind a card.
export const AGENT_UPDATE_TOOL = 'agent_update'
export const AGENT_REMOVE_TOOL = 'agent_remove'
// A lead's read of what agent_create and agent_update accept: every profile, its engine and its model ids.
export const PROFILES_LIST_TOOL = 'profiles_list'

export const AGENT_PROMPT_MAX = 20_000
export const AGENT_HANDOFF_SUMMARY_MAX = 8000
export const AGENT_HANDOFF_ITEMS_MAX = 50
export const LEAD_MEMBERS_MAX = 15

// What the card shows and the person approves: every field resolved (the tool's input, then the lead's own settings),
// so nothing the agent left out is decided after the click.
export type AgentCreateProposal = {
  name: string
  cwd: string
  prompt: string
  profile?: string
  engine: string
  model?: string
  reasoningEffort?: string
  permissionMode?: PermissionMode
  temporary: boolean
}

export const AGENT_SETTING_KEYS = ['cwd', 'profile', 'model', 'reasoningEffort', 'permissionMode'] as const
export type AgentSettingKey = (typeof AGENT_SETTING_KEYS)[number]

// An absent side is the default (no value of its own).
export type AgentSettingChange = { setting: AgentSettingKey; before?: string; after?: string }

// What the `agent_update` card shows and the person approves. `changes` are the engine settings, applied at the target's
// next conversation; `name`, `avatar` and `keep` ride the same call and land only with them.
export type AgentUpdateProposal = {
  id: string
  agent: string
  self: boolean
  changes: AgentSettingChange[]
  name?: string
  avatar?: AvatarChoice
  keep?: true
}

// What a temporary member leaves its lead when it is done; kept with the retired agent.
export type AgentHandoff = {
  summary: string
  commits?: string[]
  open?: string[]
  at: number
}

export function agentHandoffText(name: string, handoff: AgentHandoff): string {
  const lines = [`${name} is done.`, '', handoff.summary]
  if (handoff.commits && handoff.commits.length > 0) {
    lines.push('', 'Commits:', ...handoff.commits.map((commit) => `- ${commit}`))
  }
  if (handoff.open && handoff.open.length > 0) {
    lines.push('', 'Open:', ...handoff.open.map((item) => `- ${item}`))
  }
  return lines.join('\n')
}
