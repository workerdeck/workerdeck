import { AGENT_CREATE_TOOL, type AgentCreateProposal, type PermissionMode } from '@workerdeck/protocol'

type RequestLike = { toolName?: unknown; input?: unknown }

const PERMISSION_MODES: readonly string[] = ['default', 'acceptEdits', 'bypassPermissions', 'plan', 'dontAsk', 'auto']
const UNSUPERVISED_MODES: readonly PermissionMode[] = ['bypassPermissions', 'dontAsk']

export const AGENT_PROMPT_PREVIEW_LINES = 12

export function isAgentCreateTool(toolName: unknown): boolean {
  if (typeof toolName !== 'string') {
    return false
  }
  const bare = toolName.startsWith('mcp__') ? toolName.slice(toolName.indexOf('__', 5) + 2) : toolName
  return bare === AGENT_CREATE_TOOL
}

export function agentCreateProposalOf(request: RequestLike | null | undefined): AgentCreateProposal | undefined {
  if (!isAgentCreateTool(request?.toolName)) {
    return undefined
  }
  const input = request?.input !== null && typeof request?.input === 'object' ? (request.input as Record<string, unknown>) : {}
  const profile = text(input.profile)
  const model = text(input.model)
  const reasoningEffort = text(input.reasoningEffort)
  const permissionMode =
    typeof input.permissionMode === 'string' && PERMISSION_MODES.includes(input.permissionMode) ? input.permissionMode : undefined
  return {
    name: text(input.name) ?? '',
    cwd: text(input.cwd) ?? '',
    prompt: typeof input.prompt === 'string' ? input.prompt : '',
    engine: text(input.engine) ?? '',
    temporary: input.temporary === true,
    ...(profile ? { profile } : {}),
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(permissionMode ? { permissionMode: permissionMode as PermissionMode } : {}),
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

export function agentCreateTitle(proposal: AgentCreateProposal): string {
  const name = proposal.name || 'an agent'
  return proposal.temporary ? `Create temporary agent ${name}?` : `Create agent ${name}?`
}

export function agentRunsUnsupervised(mode: PermissionMode | undefined): boolean {
  return mode !== undefined && UNSUPERVISED_MODES.includes(mode)
}

// Profile, engine, model and effort on one line, in the order a person reads a model picker.
export function agentCreateRuntime(proposal: AgentCreateProposal): string {
  const parts = [
    proposal.profile ? `profile ${proposal.profile}` : 'default profile',
    proposal.engine,
    proposal.model,
    proposal.reasoningEffort,
  ]
  return parts.filter((part): part is string => typeof part === 'string' && part !== '').join(' · ')
}

export function agentPromptLines(prompt: string): string[] {
  return prompt.replace(/\s+$/, '').split('\n')
}
