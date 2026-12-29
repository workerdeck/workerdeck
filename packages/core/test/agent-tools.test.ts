import { describe, expect, it } from 'vitest'
import type { AgentCreateProposal, AgentUpdateProposal } from '@workerdeck/protocol'
import {
  AGENT_TEAM_TOOL_REFUSAL,
  AGENT_TOOL_REFUSAL,
  agentToolNames,
  runAgentTool,
  type AgentCreateGate,
  type AgentLeadGates,
  type AgentToolDirectory,
  type AgentUpdateGate,
} from '../src/lib/agent-tools.ts'
import { runChangeAvatarTool } from '../src/lib/avatar-tool.ts'
import { sessionToolSpecs } from '../src/lib/session-tools.ts'
import { SessionRunner } from '../src/index.ts'
import { fakeHarness } from './helpers/claude-harness.ts'
import { eventually } from './helpers/wait.ts'

const proposal: AgentCreateProposal = { name: 'Finn', cwd: '/tmp', prompt: 'p', engine: 'claude', temporary: false }

const carded: AgentUpdateProposal = {
  id: 'm1',
  agent: 'Finn',
  self: false,
  changes: [{ setting: 'model', before: 'opus', after: 'sonnet' }],
  name: 'Fin',
}

function directory(calls: string[], update: AgentUpdateProposal = carded): AgentToolDirectory {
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
    planUpdate: async (from, input) => {
      calls.push(`planUpdate:${from}:${input.agent ?? 'self'}:${JSON.stringify(input.avatar ?? null)}`)
      return update
    },
    update: async (from, approved) => {
      calls.push(`update:${from}:${approved.id}`)
      return 'updated'
    },
    remove: async (from, input) => {
      calls.push(`remove:${from}:${input.agent}:${input.mode}`)
      return 'removed'
    },
    profiles: async (from) => {
      calls.push(`profiles:${from}`)
      return '[]'
    },
  }
}

function lead(create: AgentCreateGate, update: AgentUpdateGate = async () => ({ allowed: true })): AgentLeadGates {
  return { create, update }
}

describe('agent tools', () => {
  it('creates only after the card allows the planned proposal', async () => {
    const calls: string[] = []
    const shown: AgentCreateProposal[] = []
    const gate: AgentCreateGate = async (card) => {
      shown.push(card)
      return { allowed: true }
    }
    const out = await runAgentTool({ directory: directory(calls), lead: lead(gate) }, 'lead', 'agent_create', { name: 'Finn', prompt: 'p' })
    expect(out).toEqual({ text: 'created', isError: false })
    expect(shown).toEqual([proposal])
    expect(calls).toEqual(['plan:lead:Finn', 'create:lead:Finn'])
  })

  it('a declined card creates nothing, and no card means no create', async () => {
    const calls: string[] = []
    const declined = await runAgentTool(
      { directory: directory(calls), lead: lead(async () => ({ allowed: false, message: 'not now' })) },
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
      await runAgentTool({ directory: failing, lead: lead(async () => ({ allowed: true })) }, 'm', 'agent_create', {
        name: 'X',
        prompt: 'p',
      }),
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

  it('agent_update raises the card for engine settings and applies nothing on a decline', async () => {
    const calls: string[] = []
    const shown: AgentUpdateProposal[] = []
    const allowed = await runAgentTool(
      {
        directory: directory(calls),
        lead: lead(
          async () => ({ allowed: true }),
          async (card) => {
            shown.push(card)
            return { allowed: true }
          },
        ),
      },
      'lead',
      'agent_update',
      { agent: 'Finn', name: 'Fin', model: 'sonnet' },
    )
    expect(allowed).toEqual({ text: 'updated', isError: false })
    expect(shown).toEqual([carded])
    const declined = await runAgentTool(
      {
        directory: directory(calls),
        lead: lead(
          async () => ({ allowed: true }),
          async () => ({ allowed: false, message: 'no' }),
        ),
      },
      'lead',
      'agent_update',
      { agent: 'Finn', model: 'sonnet' },
    )
    expect(declined).toEqual({ text: 'the person declined the change to Finn; nothing was changed: no', isError: false })
    expect(calls).toEqual(['planUpdate:lead:Finn:null', 'update:lead:m1', 'planUpdate:lead:Finn:null'])
  })

  it('rejects unknown avatar fields before either tool can reroll', async () => {
    const calls: string[] = []
    const avatar = { change: async () => String(calls.push('changed')) }
    const context = { directory: directory(calls, carded), lead: lead(async () => ({ allowed: true })) }
    expect((await runChangeAvatarTool(avatar, 'lead', { eyes: { kind: 'bar' } })).isError).toBe(true)
    expect((await runAgentTool(context, 'lead', 'agent_update', { avatar: { colour: 'blue' } })).isError).toBe(true)
    expect(calls).toEqual([])
  })

  it('agent_update with only a name, an avatar or keep needs no card', async () => {
    const calls: string[] = []
    const direct: AgentUpdateProposal = { id: 'lead', agent: 'Nova', self: true, changes: [], avatar: { seed: 'x' } }
    const never: AgentUpdateGate = async () => Promise.reject(new Error('no card expected'))
    const out = await runAgentTool(
      { directory: directory(calls, direct), lead: lead(async () => ({ allowed: true }), never) },
      'lead',
      'agent_update',
      { avatar: { seed: 'x', animal: 'fox' } },
    )
    expect(out).toEqual({ text: 'updated', isError: false })
    expect(calls[0]).toBe('planUpdate:lead:self:{"seed":"x","animal":"fox"}')
    expect(calls[1]).toBe('update:lead:lead')
    expect((await runAgentTool({ directory: directory(calls, direct) }, 'lead', 'agent_update', { avatar: {} })).isError).toBe(true)
  })

  it('agent_remove takes a member and a mode, and only on a lead', async () => {
    const calls: string[] = []
    const gates = lead(async () => ({ allowed: true }))
    expect(
      await runAgentTool({ directory: directory(calls), lead: gates }, 'lead', 'agent_remove', { agent: 'Finn', mode: 'retire' }),
    ).toEqual({
      text: 'removed',
      isError: false,
    })
    expect((await runAgentTool({ directory: directory(calls), lead: gates }, 'lead', 'agent_remove', { agent: 'Finn' })).isError).toBe(true)
    expect(await runAgentTool({ directory: directory(calls) }, 'm', 'agent_remove', { agent: 'Finn', mode: 'release' })).toEqual({
      text: AGENT_TEAM_TOOL_REFUSAL,
      isError: true,
    })
    expect(calls).toEqual(['remove:lead:Finn:retire'])
  })

  it('profiles_list answers a lead and refuses anyone else', async () => {
    const calls: string[] = []
    const gates = lead(async () => ({ allowed: true }))
    expect(await runAgentTool({ directory: directory(calls), lead: gates }, 'lead', 'profiles_list', {})).toEqual({
      text: '[]',
      isError: false,
    })
    expect((await runAgentTool({ directory: directory(calls) }, 'm', 'profiles_list', {})).isError).toBe(true)
    expect(calls).toEqual(['profiles:lead'])
  })

  it('offers the lead tools together and agent_done on its own flag', () => {
    expect(agentToolNames(true, false)).toEqual(['agent_create', 'agent_update', 'agent_remove', 'profiles_list'])
    expect(agentToolNames(false, true)).toEqual(['agent_done'])
    const names = (isLead: boolean, done: boolean) =>
      sessionToolSpecs({
        write: false,
        agents: { directory: directory([]), ...(isLead ? { lead: lead(async () => ({ allowed: true })) } : {}), done },
      }).map((spec) => spec.name)
    expect(names(true, false)).toEqual(['agent_create', 'agent_update', 'agent_remove', 'profiles_list'])
    expect(names(false, true)).toEqual(['agent_done'])
    expect(names(false, false)).toEqual([])
  })

  it('the Claude runner pre-allows agent_create and agent_update and raises the update card in the tool', async () => {
    const harness = fakeHarness()
    const calls: string[] = []
    const runner = new SessionRunner({ cwd: '/tmp/p', queryFn: harness.queryFn, agentTools: directory(calls), agentCreate: true })
    void runner.start()
    await eventually(() => expect(harness.captured.options).toBeDefined())
    const [allow] = harness.captured.options!.hooks!.PreToolUse!
    expect(allow!.matcher).toBe('^mcp__workerdeck__(agent_create|agent_update)$')
    const server = (harness.captured.options!.mcpServers as Record<string, { instance: unknown }>).workerdeck
    const tools = (server.instance as Record<string, Record<string, { handler: (args: unknown, extra: unknown) => Promise<unknown> }>>)[
      '_registeredTools'
    ]!
    expect(Object.keys(tools)).toEqual(expect.arrayContaining(['agent_create', 'agent_update', 'agent_remove', 'profiles_list']))
    const pending = tools.agent_update!.handler({ agent: 'Finn', model: 'sonnet' }, {})
    await eventually(() => expect(runner.pendingApprovals).toHaveLength(1))
    expect(runner.pendingApprovals[0]).toMatchObject({ toolName: 'agent_update', input: carded, title: "Change Finn's settings?" })
    expect(runner.info().status).toBe('awaiting_approval')
    runner.resolvePermission(runner.pendingApprovals[0]!.id, { behavior: 'deny', message: 'later' })
    expect(await pending).toMatchObject({ content: [{ text: 'the person declined the change to Finn; nothing was changed: later' }] })
    expect(calls).toEqual([`planUpdate:${runner.id}:Finn:null`])
  })

  it('a lead with agentAutoApprove applies its cards without a person, except a move to bypassPermissions', async () => {
    const harness = fakeHarness()
    const calls: string[] = []
    const bypass: AgentUpdateProposal = { ...carded, changes: [{ setting: 'permissionMode', after: 'bypassPermissions' }] }
    const update = { current: carded }
    const dir = { ...directory(calls), planUpdate: async () => update.current }
    const runner = new SessionRunner({ cwd: '/tmp/p', queryFn: harness.queryFn, agentTools: dir, agentCreate: true, agentAutoApprove: true })
    void runner.start()
    await eventually(() => expect(harness.captured.options).toBeDefined())
    const server = (harness.captured.options!.mcpServers as Record<string, { instance: unknown }>).workerdeck
    const tools = (server.instance as Record<string, Record<string, { handler: (args: unknown, extra: unknown) => Promise<unknown> }>>)[
      '_registeredTools'
    ]!
    await tools.agent_update!.handler({ agent: 'Finn', model: 'sonnet' }, {})
    await tools.agent_create!.handler({ name: 'Finn', prompt: 'p' }, {})
    expect(runner.pendingApprovals).toHaveLength(0)
    expect(calls).toEqual(expect.arrayContaining([`update:${runner.id}:m1`, `create:${runner.id}:Finn`]))
    update.current = bypass
    const pending = tools.agent_update!.handler({ agent: 'Finn', permissionMode: 'bypassPermissions' }, {})
    await eventually(() => expect(runner.pendingApprovals).toHaveLength(1))
    runner.resolvePermission(runner.pendingApprovals[0]!.id, { behavior: 'deny', message: 'no' })
    await pending
  })
})
