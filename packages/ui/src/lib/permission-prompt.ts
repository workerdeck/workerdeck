import type { AgentCreateProposal, AgentUpdateProposal, PermissionRequest } from '@workerdeck/protocol'
import { agentCreateProposalOf, agentCreateTitle } from './agent-create.ts'
import { agentUpdateProposalOf, agentUpdateTitle } from './agent-update.ts'
import { planFromRequest } from './plan-request.ts'
import { shellRequestPayload, shellRequestTitle, type ShellRequestPayload } from './shell-request.ts'

export type PermissionChoiceKey = 'allow' | 'deny' | 'stop'

export type PermissionChoice = {
  key: PermissionChoiceKey
  button: string
  option: string
  danger?: boolean
}

export type PermissionPromptModel = {
  plan?: string
  shell?: ShellRequestPayload
  agent?: AgentCreateProposal
  agentUpdate?: AgentUpdateProposal
  heading: string
  question: string
  description?: string
  decisionReason?: string
  choices: [PermissionChoice, PermissionChoice, ...PermissionChoice[]]
  denyPlaceholder: string
}

type PermissionRequestLike = Pick<PermissionRequest, 'toolName' | 'input' | 'title' | 'displayName' | 'description' | 'decisionReason'>

export function permissionPromptModel(request: PermissionRequestLike): PermissionPromptModel {
  const plan = planFromRequest(request)
  const shell = plan ? undefined : shellRequestPayload(request)
  const context = { description: request.description, decisionReason: request.decisionReason }
  if (plan) {
    return {
      plan,
      heading: 'Plan ready for review',
      question: 'Ready to implement this plan?',
      ...context,
      choices: [
        { key: 'allow', button: 'Approve plan', option: 'Approve plan' },
        { key: 'deny', button: 'Keep planning', option: 'Keep planning - tell it what to change' },
        { key: 'stop', button: 'Stop the turn', option: 'No, and stop the turn', danger: true },
      ],
      denyPlaceholder: 'What should change? (optional) - the agent keeps planning and reads this',
    }
  }
  const agent = plan || shell ? undefined : agentCreateProposalOf(request)
  if (agent) {
    return {
      agent,
      heading: agentCreateTitle(agent),
      question: 'Create this agent and send it the prompt?',
      decisionReason: request.decisionReason,
      choices: [
        { key: 'allow', button: 'Create', option: 'Yes, create it' },
        { key: 'deny', button: "Don't create", option: 'No, and tell the lead why' },
        { key: 'stop', button: "Don't create & stop", option: 'No, and stop the turn', danger: true },
      ],
      denyPlaceholder: 'Reason (optional) - the lead reads this',
    }
  }
  const agentUpdate = plan || shell ? undefined : agentUpdateProposalOf(request)
  if (agentUpdate) {
    return {
      agentUpdate,
      heading: agentUpdateTitle(agentUpdate),
      question: 'Apply these settings at its next conversation?',
      description: request.description,
      decisionReason: request.decisionReason,
      choices: [
        { key: 'allow', button: 'Allow', option: 'Yes, change them' },
        { key: 'deny', button: 'Deny', option: 'No, and tell the lead why' },
      ],
      denyPlaceholder: 'Reason (optional) - the lead reads this; nothing changes',
    }
  }
  if (shell?.kind === 'propose') {
    return {
      shell,
      heading: shellRequestTitle(shell),
      question: 'Run it in a visible shell? The agent gets the exit code and the output.',
      description: shell.description,
      decisionReason: request.decisionReason,
      choices: [
        { key: 'allow', button: 'Run', option: 'Yes, run it' },
        { key: 'deny', button: "Don't run", option: "No, and tell the agent why" },
        { key: 'stop', button: "Don't run & stop", option: 'No, and stop the turn', danger: true },
      ],
      denyPlaceholder: 'Reason (optional) - the agent reads this',
    }
  }
  return {
    shell,
    heading: shell ? shellRequestTitle(shell) : (request.title ?? request.displayName ?? 'Permission needed'),
    question: shell ? 'Do you want to let it?' : 'Do you want to proceed?',
    ...context,
    choices: [
      { key: 'allow', button: 'Allow', option: 'Yes' },
      { key: 'deny', button: 'Deny', option: 'No, and tell the agent what to do differently' },
      { key: 'stop', button: 'Deny & stop', option: 'No, and stop the turn', danger: true },
    ],
    denyPlaceholder: 'Reason (optional) - the agent reads this and can try something else',
  }
}
