import { describe, expect, it } from 'vitest'
import type { ComponentType } from 'react'
import { TerminalAgentCreatePrompt } from '../src/components/terminal/AgentCreatePrompt.tsx'
import type { ApprovalPromptProps } from '../src/components/agent/SessionPanel.tsx'
import {
  agentCreateProposalOf,
  agentCreateRuntime,
  agentCreateTitle,
  agentPromptLines,
  agentRunsUnsupervised,
  isAgentCreateTool,
} from '../src/lib/agent-create.ts'
import { permissionPromptModel } from '../src/lib/permission-prompt.ts'

const INPUT = {
  name: 'scout',
  cwd: '/srv/deck',
  prompt: 'Find the flaky test.\n',
  profile: 'silkweave',
  engine: 'claude',
  model: 'opus',
  reasoningEffort: 'high',
  permissionMode: 'acceptEdits',
  temporary: true,
}

describe('agentCreateProposalOf', () => {
  it('recognises the bare and the MCP-prefixed tool name only', () => {
    expect(isAgentCreateTool('agent_create')).toBe(true)
    expect(isAgentCreateTool('mcp__workerdeck__agent_create')).toBe(true)
    expect(isAgentCreateTool('agent_done')).toBe(false)
    expect(isAgentCreateTool(undefined)).toBe(false)
  })

  it('reads every field of the proposal', () => {
    expect(agentCreateProposalOf({ toolName: 'mcp__workerdeck__agent_create', input: INPUT })).toEqual(INPUT)
  })

  it('drops blank optional fields and an unknown permission mode, and defaults temporary to false', () => {
    const input = { name: 'a', cwd: '/x', prompt: 'p', engine: 'codex', model: ' ', permissionMode: 'yolo' }
    expect(agentCreateProposalOf({ toolName: 'agent_create', input })).toEqual({
      name: 'a',
      cwd: '/x',
      prompt: 'p',
      engine: 'codex',
      temporary: false,
    })
  })

  it('ignores other tools and survives a missing input', () => {
    expect(agentCreateProposalOf({ toolName: 'shell_propose', input: INPUT })).toBeUndefined()
    expect(agentCreateProposalOf({ toolName: 'agent_create' })?.name).toBe('')
  })
})

describe('agent create card text', () => {
  it('titles the card by name and says when the member is temporary', () => {
    const proposal = agentCreateProposalOf({ toolName: 'agent_create', input: INPUT })!
    expect(agentCreateTitle(proposal)).toBe('Create temporary agent scout?')
    expect(agentCreateTitle({ ...proposal, temporary: false })).toBe('Create agent scout?')
  })

  it('joins profile, engine, model and effort, naming the default profile when none is set', () => {
    const proposal = agentCreateProposalOf({ toolName: 'agent_create', input: INPUT })!
    expect(agentCreateRuntime(proposal)).toBe('profile silkweave · claude · opus · high')
    expect(agentCreateRuntime({ name: 'a', cwd: '/', prompt: '', engine: 'codex', temporary: false })).toBe('default profile · codex')
  })

  it('flags the two modes that never ask', () => {
    expect(agentRunsUnsupervised('bypassPermissions')).toBe(true)
    expect(agentRunsUnsupervised('dontAsk')).toBe(true)
    expect(agentRunsUnsupervised('acceptEdits')).toBe(false)
    expect(agentRunsUnsupervised(undefined)).toBe(false)
  })

  it('splits the prompt into lines without a trailing blank', () => {
    expect(agentPromptLines('a\n\nb\n\n')).toEqual(['a', '', 'b'])
  })

  it('gives the permission model a create heading and create choices', () => {
    const model = permissionPromptModel({ toolName: 'mcp__workerdeck__agent_create', input: { ...INPUT, temporary: false } })
    expect(model.agent?.name).toBe('scout')
    expect(model.heading).toBe('Create agent scout?')
    expect(permissionPromptModel({ toolName: 'agent_create', input: INPUT, description: INPUT.prompt }).description).toBeUndefined()
    expect(model.choices.map((choice) => choice.key)).toEqual(['allow', 'deny', 'stop'])
  })

  it('fits the approval prompt slot, so a host can fall back to it', () => {
    const prompt: ComponentType<ApprovalPromptProps> = TerminalAgentCreatePrompt
    expect(typeof prompt).toBe('function')
  })
})
