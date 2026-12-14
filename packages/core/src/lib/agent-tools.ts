import { z } from 'zod'
import {
  AGENT_CREATE_TOOL,
  AGENT_DONE_TOOL,
  AGENT_HANDOFF_ITEMS_MAX,
  AGENT_HANDOFF_SUMMARY_MAX,
  AGENT_PROMPT_MAX,
  AGENT_REMOVE_TOOL,
  AGENT_UPDATE_TOOL,
  PROFILES_LIST_TOOL,
  type AgentCreateProposal,
  type AgentUpdateProposal,
  type PermissionMode,
} from '@workerdeck/protocol'
import { CHANGE_AVATAR_TOOL_SHAPE, avatarRequestOf, type AvatarRequest } from './avatar-tool.ts'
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

export type AgentUpdateInput = {
  agent?: string
  name?: string
  avatar?: AvatarRequest
  keep?: boolean
  cwd?: string
  profile?: string
  model?: string
  reasoningEffort?: string
  permissionMode?: PermissionMode
}

export type AgentRemoveInput = { agent: string; mode: 'release' | 'retire' }

// The gateway's side of the agent tools. `plan` and `planUpdate` resolve and vet a request into what its card shows and
// throw a refusal; `create` and `update` run only after a person allowed that exact proposal (an update with no engine
// setting needs no card).
export interface AgentToolDirectory {
  plan(from: string, input: AgentCreateInput): Promise<AgentCreateProposal>
  create(from: string, proposal: AgentCreateProposal): Promise<string>
  done(from: string, input: AgentDoneInput): Promise<string>
  planUpdate(from: string, input: AgentUpdateInput): Promise<AgentUpdateProposal>
  update(from: string, proposal: AgentUpdateProposal): Promise<string>
  remove(from: string, input: AgentRemoveInput): Promise<string>
  profiles(from: string): Promise<string>
}

export type AgentCreateVerdict = { allowed: true } | { allowed: false; message?: string }

export type AgentCreateGate = (proposal: AgentCreateProposal, signal?: AbortSignal) => Promise<AgentCreateVerdict>

export type AgentUpdateGate = (proposal: AgentUpdateProposal, signal?: AbortSignal) => Promise<AgentCreateVerdict>

// Present only on a lead's session: what offers agent_create, agent_update and agent_remove.
export type AgentLeadGates = { create: AgentCreateGate; update: AgentUpdateGate }

export type AgentToolContext = { directory: AgentToolDirectory; lead?: AgentLeadGates; signal?: AbortSignal }

export const AGENT_TOOL_REFUSAL = 'creating agents is not available on this session'
export const AGENT_TEAM_TOOL_REFUSAL = 'only a lead may change or remove agents, and this session is not one'
const PROFILES_LIST_REFUSAL = 'only a lead may list profiles, and this session is not one'

const PERMISSION_MODES = [
  'default',
  'acceptEdits',
  'bypassPermissions',
  'plan',
  'dontAsk',
  'auto',
] as const satisfies readonly PermissionMode[]

const item = z.string().trim().min(1).max(500)

const agentRef = z.string().trim().min(1).max(200)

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
  agent_update: {
    description:
      'Change yourself or a member of the team you lead. `name`, `avatar` and `keep` apply at once. `cwd`, `profile`, ' +
      '`model`, `reasoningEffort` and `permissionMode` need a person to approve them on a card and apply at the ' +
      "agent's next conversation; a call that changes any of them applies nothing until the card is answered, and " +
      'nothing on a decline. Only a lead may call it, and only on itself and its own members.',
    shape: {
      agent: agentRef.optional().describe('Name or id of yourself or one of your members; omitted means yourself'),
      name: z.string().trim().min(1).max(60).optional().describe('A new name, unique on this gateway'),
      avatar: z
        .object(CHANGE_AVATAR_TOOL_SHAPE.shape)
        .optional()
        .describe('A new avatar, as change_avatar takes it: {} rolls a new robot, `seed` rolls one, parts merge over the current face'),
      keep: z.literal(true).optional().describe('true: a temporary member becomes a permanent one'),
      cwd: z.string().trim().min(1).optional().describe('Absolute working directory'),
      profile: z.string().trim().min(1).optional().describe('Gateway profile (and so engine and account) to run on'),
      model: z.string().trim().min(1).optional(),
      reasoningEffort: z.string().trim().min(1).optional(),
      permissionMode: z.enum(PERMISSION_MODES).optional(),
    },
  },
  profiles_list: {
    description:
      "List the profiles agent_create and agent_update accept: each one's engine, availability, default model and the " +
      'exact model ids it offers. Only a lead may call it.',
    shape: {},
  },
  agent_remove: {
    description:
      'Remove a member from the team you lead. `release`: it leaves the team and stays as an agent of its own. ' +
      '`retire`: it is retired like a deleted agent (its history is kept), and a turn it is running stops at once. Only ' +
      'on your own members, never yourself.',
    shape: {
      agent: agentRef.describe('Name or id of one of your members'),
      mode: z.enum(['release', 'retire']),
    },
  },
} as const

export const AGENT_TOOL_NAMES = [AGENT_CREATE_TOOL, AGENT_UPDATE_TOOL, AGENT_REMOVE_TOOL, PROFILES_LIST_TOOL, AGENT_DONE_TOOL] as const

export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number]

const AGENT_TOOLS = defineToolFamily<typeof AGENT_TOOL_SHAPES, AgentToolContext>(AGENT_TOOL_SHAPES, {
  agent_create: async ({ directory, lead, signal }, from, input) => {
    if (!lead) {
      return { text: AGENT_TOOL_REFUSAL, isError: true }
    }
    const proposal = await directory.plan(from, input)
    const verdict = await lead.create(proposal, signal)
    if (!verdict.allowed) {
      return { text: `the person did not create ${proposal.name}${verdict.message ? `: ${verdict.message}` : ''}`, isError: false }
    }
    return { text: await directory.create(from, proposal), isError: false }
  },
  agent_update: async ({ directory, lead, signal }, from, { avatar, ...input }) => {
    if (!lead) {
      return { text: AGENT_TEAM_TOOL_REFUSAL, isError: true }
    }
    const proposal = await directory.planUpdate(from, { ...input, ...(avatar ? { avatar: avatarRequestOf(avatar) } : {}) })
    if (proposal.changes.length > 0) {
      const verdict = await lead.update(proposal, signal)
      if (!verdict.allowed) {
        const why = verdict.message ? `: ${verdict.message}` : ''
        return { text: `the person declined the change to ${proposal.agent}; nothing was changed${why}`, isError: false }
      }
    }
    return { text: await directory.update(from, proposal), isError: false }
  },
  agent_remove: async ({ directory, lead }, from, input) =>
    lead ? { text: await directory.remove(from, input), isError: false } : { text: AGENT_TEAM_TOOL_REFUSAL, isError: true },
  profiles_list: async ({ directory, lead }, from) =>
    lead ? { text: await directory.profiles(from), isError: false } : { text: PROFILES_LIST_REFUSAL, isError: true },
  agent_done: async ({ directory }, from, input) => ({ text: await directory.done(from, input), isError: false }),
})

export const AGENT_TOOL_SHAPE = AGENT_TOOL_SHAPES

export function agentToolNames(lead: boolean, done: boolean): AgentToolName[] {
  return AGENT_TOOL_NAMES.filter((name) => (name === AGENT_DONE_TOOL ? done : lead))
}

export function isAgentToolName(name: string): name is AgentToolName {
  return AGENT_TOOLS.is(name)
}

export function runAgentTool(context: AgentToolContext, from: string, name: AgentToolName, args: unknown): Promise<GatewayToolOutput> {
  return AGENT_TOOLS.run(context, from, name, args)
}

export function agentToolDirectoryHandle(own: () => AgentToolDirectory | undefined): AgentToolDirectory {
  return lateBoundDirectory<AgentToolDirectory>(
    ['plan', 'create', 'done', 'planUpdate', 'update', 'remove', 'profiles'],
    own,
    'agents cannot be created on this gateway',
  )
}
