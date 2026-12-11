import { describe, expect, it } from 'vitest'
import type { AgentCreateProposal } from '@workerdeck/protocol'
import { AGENT_TOOL_REFUSAL, agentToolNames, runAgentTool, type AgentCreateGate, type AgentToolDirectory } from '../src/lib/agent-tools.ts'
import { sessionToolSpecs } from '../src/lib/session-tools.ts'

const proposal: AgentCreateProposal = { name: 'Finn', cwd: '/tmp', prompt: 'p', engine: 'claude', temporary: false }

function directory(calls: string[]): AgentToolDirectory {
  return {
    plan: async (from, input) => {
      calls.push(`plan:${from}:${input.name}`)
      return proposal
    },
    create: async (from, approved) => {
      calls.push(`create:${from}:${approved.name}`)
      return 'created'
    },
    done: async (from, input) => {
      calls.push(`done:${from}:${input.summary}`)
      return 'bye'
    },
  }
}

describe('agent tools', () => {
  it('creates only after the card allows the planned proposal', async () => {
    const calls: string[] = []
    const shown: AgentCreateProposal[] = []
    const gate: AgentCreateGate = async (card) => {
      shown.push(card)
      return { allowed: true }
    }
    const out = await runAgentTool({ directory: directory(calls), gate }, 'lead', 'agent_create', { name: 'Finn', prompt: 'p' })
    expect(out).toEqual({ text: 'created', isError: false })
    expect(shown).toEqual([proposal])
    expect(calls).toEqual(['plan:lead:Finn', 'create:lead:Finn'])
  })

  it('a declined card creates nothing, and no card means no create', async () => {
    const calls: string[] = []
    const declined = await runAgentTool(
      { directory: directory(calls), gate: async () => ({ allowed: false, message: 'not now' }) },
      'lead',
      'agent_create',
      { name: 'Finn', prompt: 'p' },
    )
    expect(declined).toEqual({ text: 'the person did not create Finn: not now', isError: false })
    const refused = await runAgentTool({ directory: directory(calls) }, 'lead', 'agent_create', { name: 'Finn', prompt: 'p' })
    expect(refused).toEqual({ text: AGENT_TOOL_REFUSAL, isError: true })
    expect(calls).toEqual(['plan:lead:Finn'])
  })

  it('a planning refusal reaches the model as an error; agent_done validates and reports', async () => {
    const failing: AgentToolDirectory = { ...directory([]), plan: async () => Promise.reject(new Error('only a lead may create agents')) }
    expect(
      await runAgentTool({ directory: failing, gate: async () => ({ allowed: true }) }, 'm', 'agent_create', { name: 'X', prompt: 'p' }),
    ).toEqual({
      text: 'only a lead may create agents',
      isError: true,
    })
    const calls: string[] = []
    expect((await runAgentTool({ directory: directory(calls) }, 't', 'agent_done', {})).isError).toBe(true)
    expect(await runAgentTool({ directory: directory(calls) }, 't', 'agent_done', { summary: 'ok' })).toEqual({
      text: 'bye',
      isError: false,
    })
  })

  it('offers each tool on its own flag', () => {
    expect(agentToolNames(true, false)).toEqual(['agent_create'])
    expect(agentToolNames(false, true)).toEqual(['agent_done'])
    const names = (create: boolean, done: boolean) =>
      sessionToolSpecs({
        write: false,
        agents: { directory: directory([]), ...(create ? { create: async () => ({ allowed: true }) } : {}), done },
      }).map((spec) => spec.name)
    expect(names(true, false)).toEqual(['agent_create'])
    expect(names(false, true)).toEqual(['agent_done'])
    expect(names(false, false)).toEqual([])
  })
})
