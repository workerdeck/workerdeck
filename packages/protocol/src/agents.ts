import type { AgentFace } from './faces.ts'
import type { PermissionMode, SessionInfo } from './index.ts'

export type AgentRef = {
  id: string
  name: string
  face?: AgentFace
  lead?: string
  leadGateway?: string
  team?: string
  leads?: true
  order?: number
  exposure?: Exposure
  // Which conversation the agent is on, from 1: each restart ("New conversation") starts the next one.
  conversation?: number
}

export const INSTRUCTION_SCOPES = ['ancestors', 'cwd'] as const
export type InstructionScope = (typeof INSTRUCTION_SCOPES)[number]

export function isInstructionScope(value: unknown): value is InstructionScope {
  return value === 'ancestors' || value === 'cwd'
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
  agentContextReset?: boolean
  sleepAfterMs?: number
}

// `op` names the join this binding came from; `unconfirmed` is a half carried over from before operation ids, which
// restricts like a member but reaches nobody until the lead's gateway confirms it.
export type RemoteLead = {
  name: string
  owner?: string
  state: 'joined' | 'unreachable' | 'unconfirmed'
  since: number
  op?: string
}

export type RemoteMember = {
  agent: string
  name?: string
  owner?: string
  state: 'invited' | 'accepted' | 'unconfirmed'
  at: number
  expiresAt?: number
  unreachableSince?: number
  op?: string
  invite?: string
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
  remoteLead?: RemoteLead
  remoteMembers?: RemoteMember[]
}

// The identity a create or a PATCH names a session with; the session's own request carries cwd, profile and model.
export type SessionAgentRequest = {
  name?: string
  instructionScope?: InstructionScope
  sleepAfterMs?: number
  lead?: string
}

export type InviteRemoteMemberRequest = { agent: string; owner?: string }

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
}

export type RetireAgentRequest = { members?: 'release' | 'retire'; expectedGeneration: number }

export type AgentsResponse = { agents: AgentInfo[] }

export type AgentResponse = { agent: AgentInfo; session?: SessionInfo }

export const AGENT_SLEEP_AFTER_MS_DEFAULT = 15 * 60_000

export function agentRef(agent: AgentInfo, team: { leadName?: string; leadGateway?: string; leads?: boolean } = {}): AgentRef {
  const ref: AgentRef = { id: agent.id, name: agent.name }
  if (agent.face !== undefined) {
    ref.face = agent.face
  }
  if (agent.lead !== undefined) {
    ref.lead = agent.lead
    if (team.leadGateway !== undefined) {
      ref.leadGateway = team.leadGateway
    }
    if (team.leadName !== undefined) {
      ref.team = team.leadName
    }
  }
  if (team.leads) {
    ref.leads = true
  }
  if (agent.order !== undefined) {
    ref.order = agent.order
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
