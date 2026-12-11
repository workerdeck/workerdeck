import { z } from 'zod'
import {
  AGENT_CREATE_TOOL,
  AGENT_DONE_TOOL,
  AGENT_HANDOFF_ITEMS_MAX,
  AGENT_HANDOFF_SUMMARY_MAX,
  AGENT_PROMPT_MAX,
  type AgentCreateProposal,
  type PermissionMode,
} from '@workerdeck/protocol'
import { defineToolFamily, lateBoundDirectory, type GatewayToolOutput } from './gateway-tools.ts'

export type AgentCreateInput = {
  name: string
  cwd?: string
  prompt: string
  profile?: string
  model?: string
  reasoningEffort?: string
  permissionMode?: PermissionMode
  temporary?: boolean
}

export type AgentDoneInput = { summary: string; commits?: string[]; open?: string[] }

// The gateway's side of `agent_create` and `agent_done`. `plan` resolves and vets the request into what the card shows
// and throws a refusal; `create` runs only after a person allowed that exact proposal.
export interface AgentToolDirectory {
  plan(from: string, input: AgentCreateInput): Promise<AgentCreateProposal>
  create(from: string, proposal: AgentCreateProposal): Promise<string>
  done(from: string, input: AgentDoneInput): Promise<string>
}

export type AgentCreateVerdict = { allowed: true } | { allowed: false; message?: string }

export type AgentCreateGate = (proposal: AgentCreateProposal, signal?: AbortSignal) => Promise<AgentCreateVerdict>

export type AgentToolContext = { directory: AgentToolDirectory; gate?: AgentCreateGate; signal?: AbortSignal }

export const AGENT_TOOL_REFUSAL = 'creating agents is not available on this session'

const PERMISSION_MODES = [
  'default',
  'acceptEdits',
  'bypassPermissions',
  'plan',
  'dontAsk',
  'auto',
] as const satisfies readonly PermissionMode[]

const item = z.string().trim().min(1).max(500)

const AGENT_TOOL_SHAPES = {
  agent_create: {
    description:
      'Create a named member of the team you lead and start it on `prompt`. A person approves every create on a card that ' +
      'shows the resolved settings. Omitted fields come from your own session; the profile decides the engine. Returns at once; talk to the member with peers_send. `temporary: true` makes a ' +
      'member for one task: it reports with agent_done and then retires. Only a lead (an agent with no lead of its own) may create.',
    shape: {
      name: z.string().trim().min(1).max(60).describe("The new agent's name, unique on this gateway"),
      prompt: z.string().trim().min(1).max(AGENT_PROMPT_MAX).describe('Its first message: the role or the task'),
      cwd: z.string().trim().min(1).optional().describe('Absolute working directory; defaults to yours'),
      profile: z.string().trim().min(1).optional().describe('Gateway profile (and so engine and account) to run on'),
      model: z.string().trim().min(1).optional(),
      reasoningEffort: z.string().trim().min(1).optional(),
      permissionMode: z.enum(PERMISSION_MODES).optional(),
      temporary: z.boolean().optional().describe('true: a one-task member that reports with agent_done, then retires'),
    },
  },
  agent_done: {
    description:
      'Report that your task is done. Your lead receives the handoff as a message, it is kept with your history, and this ' +
      'agent then retires. Commit your work first. Call it once, as the last thing you do.',
    shape: {
      summary: z.string().trim().min(1).max(AGENT_HANDOFF_SUMMARY_MAX).describe('What you did and what the lead needs to know'),
      commits: z.array(item).max(AGENT_HANDOFF_ITEMS_MAX).optional().describe('Commits you made, "<hash> <subject>"'),
      open: z.array(item).max(AGENT_HANDOFF_ITEMS_MAX).optional().describe('Open items you did not finish'),
    },
  },
} as const

export const AGENT_TOOL_NAMES = [AGENT_CREATE_TOOL, AGENT_DONE_TOOL] as const

export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number]

const AGENT_TOOLS = defineToolFamily<typeof AGENT_TOOL_SHAPES, AgentToolContext>(AGENT_TOOL_SHAPES, {
  agent_create: async ({ directory, gate, signal }, from, input) => {
    if (!gate) {
      return { text: AGENT_TOOL_REFUSAL, isError: true }
    }
    const proposal = await directory.plan(from, input)
    const verdict = await gate(proposal, signal)
    if (!verdict.allowed) {
      return { text: `the person did not create ${proposal.name}${verdict.message ? `: ${verdict.message}` : ''}`, isError: false }
    }
    return { text: await directory.create(from, proposal), isError: false }
  },
  agent_done: async ({ directory }, from, input) => ({ text: await directory.done(from, input), isError: false }),
})

export const AGENT_TOOL_SHAPE = AGENT_TOOL_SHAPES

export function agentToolNames(create: boolean, done: boolean): AgentToolName[] {
  return AGENT_TOOL_NAMES.filter((name) => (name === AGENT_CREATE_TOOL ? create : done))
}

export function isAgentToolName(name: string): name is AgentToolName {
  return AGENT_TOOLS.is(name)
}

export function runAgentTool(context: AgentToolContext, from: string, name: AgentToolName, args: unknown): Promise<GatewayToolOutput> {
  return AGENT_TOOLS.run(context, from, name, args)
}

export function agentToolDirectoryHandle(own: () => AgentToolDirectory | undefined): AgentToolDirectory {
  return lateBoundDirectory<AgentToolDirectory>(['plan', 'create', 'done'], own, 'agents cannot be created on this gateway')
}
