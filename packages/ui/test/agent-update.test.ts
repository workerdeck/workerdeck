import { describe, expect, it } from 'vitest'
import type { ComponentType } from 'react'
import { TerminalAgentUpdatePrompt } from '../src/components/terminal/AgentUpdatePrompt.tsx'
import type { ApprovalPromptProps } from '../src/components/agent/SessionPanel.tsx'
import {
  agentSettingLabel,
  agentSettingValue,
  agentUpdateAlso,
  agentUpdateProposalOf,
  agentUpdateTitle,
  isAgentUpdateTool,
} from '../src/lib/agent-update.ts'
import { permissionPromptModel } from '../src/lib/permission-prompt.ts'

const INPUT = {
  id: 'a1',
  agent: 'Finn',
  self: false,
  changes: [
    { setting: 'model', before: 'opus', after: 'sonnet' },
    { setting: 'permissionMode', after: 'acceptEdits' },
  ],
  name: 'Fin',
  avatar: { seed: 'x' },
  keep: true,
}

describe('agentUpdateProposalOf', () => {
  it('recognises the bare and the MCP-prefixed tool name only', () => {
    expect(isAgentUpdateTool('agent_update')).toBe(true)
    expect(isAgentUpdateTool('mcp__workerdeck__agent_update')).toBe(true)
    expect(isAgentUpdateTool('agent_create')).toBe(false)
    expect(isAgentUpdateTool(undefined)).toBe(false)
  })

  it('reads every field and drops unknown settings and blank values', () => {
    expect(agentUpdateProposalOf({ toolName: 'mcp__workerdeck__agent_update', input: INPUT })).toEqual(INPUT)
    const input = {
      id: 'a',
      agent: 'B',
      changes: [
        { setting: 'colour', after: 'red' },
        { setting: 'cwd', before: ' ', after: '/x' },
      ],
    }
    expect(agentUpdateProposalOf({ toolName: 'agent_update', input })).toEqual({
      id: 'a',
      agent: 'B',
      self: false,
      changes: [{ setting: 'cwd', after: '/x' }],
    })
    expect(agentUpdateProposalOf({ toolName: 'agent_create', input: INPUT })).toBeUndefined()
    expect(agentUpdateProposalOf({ toolName: 'agent_update' })?.changes).toEqual([])
  })
})

describe('agent update card text', () => {
  it('titles the card by the target, and says when the lead changes itself', () => {
    const proposal = agentUpdateProposalOf({ toolName: 'agent_update', input: INPUT })!
    expect(agentUpdateTitle(proposal)).toBe("Change Finn's settings?")
    expect(agentUpdateTitle({ ...proposal, self: true })).toBe("Change Finn's own settings?")
  })

  it('names settings and their defaults, and lists what rides the call', () => {
    expect(agentSettingLabel('reasoningEffort')).toBe('effort')
    expect(agentSettingValue('model', undefined)).toBe('profile default')
    expect(agentSettingValue('model', 'opus')).toBe('opus')
    const proposal = agentUpdateProposalOf({ toolName: 'agent_update', input: INPUT })!
    expect(agentUpdateAlso(proposal)).toEqual(['renames it to Fin', 'changes its avatar', 'keeps it as a permanent member'])
  })

  it('gives the permission model an update heading and Allow and Deny only', () => {
    const model = permissionPromptModel({ toolName: 'agent_update', input: INPUT, description: "Applies at Finn's next conversation." })
    expect(model.agentUpdate?.agent).toBe('Finn')
    expect(model.agent).toBeUndefined()
    expect(model.heading).toBe("Change Finn's settings?")
    expect(model.description).toBe("Applies at Finn's next conversation.")
    expect(model.choices.map((choice) => choice.key)).toEqual(['allow', 'deny'])
  })

  it('fits the approval prompt slot, so a host can fall back to it', () => {
    const prompt: ComponentType<ApprovalPromptProps> = TerminalAgentUpdatePrompt
    expect(typeof prompt).toBe('function')
  })
})
