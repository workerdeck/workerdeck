import {
  AGENT_SETTING_KEYS,
  AGENT_UPDATE_TOOL,
  type AgentSettingChange,
  type AgentSettingKey,
  type AgentUpdateProposal,
} from '@workerdeck/protocol'

type RequestLike = { toolName?: unknown; input?: unknown }

const SETTING_LABELS: Record<AgentSettingKey, string> = {
  cwd: 'folder',
  profile: 'profile',
  model: 'model',
  reasoningEffort: 'effort',
  permissionMode: 'permissions',
}

const DEFAULT_LABELS: Record<AgentSettingKey, string> = {
  cwd: 'default',
  profile: 'default profile',
  model: 'profile default',
  reasoningEffort: 'default',
  permissionMode: 'default',
}

export function isAgentUpdateTool(toolName: unknown): boolean {
  if (typeof toolName !== 'string') {
    return false
  }
  const bare = toolName.startsWith('mcp__') ? toolName.slice(toolName.indexOf('__', 5) + 2) : toolName
  return bare === AGENT_UPDATE_TOOL
}

export function agentUpdateProposalOf(request: RequestLike | null | undefined): AgentUpdateProposal | undefined {
  if (!isAgentUpdateTool(request?.toolName)) {
    return undefined
  }
  const input = isRecord(request?.input) ? request.input : {}
  const changes = Array.isArray(input.changes) ? input.changes.flatMap(changeOf) : []
  const name = text(input.name)
  return {
    id: text(input.id) ?? '',
    agent: text(input.agent) ?? '',
    self: input.self === true,
    changes,
    ...(name ? { name } : {}),
    ...(isRecord(input.avatar) ? { avatar: input.avatar } : {}),
    ...(input.keep === true ? { keep: true as const } : {}),
  }
}

function changeOf(value: unknown): AgentSettingChange[] {
  if (!isRecord(value) || !AGENT_SETTING_KEYS.includes(value.setting as AgentSettingKey)) {
    return []
  }
  const before = text(value.before)
  const after = text(value.after)
  return [{ setting: value.setting as AgentSettingKey, ...(before ? { before } : {}), ...(after ? { after } : {}) }]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

export function agentUpdateTitle(proposal: AgentUpdateProposal): string {
  const name = proposal.agent || 'an agent'
  return proposal.self ? `Change ${name}'s own settings?` : `Change ${name}'s settings?`
}

export function agentSettingLabel(setting: AgentSettingKey): string {
  return SETTING_LABELS[setting]
}

export function agentSettingValue(setting: AgentSettingKey, value: string | undefined): string {
  return value ?? DEFAULT_LABELS[setting]
}

// The changes riding the call that need no card of their own, said once beside the settings they wait for.
export function agentUpdateAlso(proposal: AgentUpdateProposal): string[] {
  return [
    ...(proposal.name ? [`renames it to ${proposal.name}`] : []),
    ...(proposal.avatar ? ['changes its avatar'] : []),
    ...(proposal.keep ? ['keeps it as a permanent member'] : []),
  ]
}
