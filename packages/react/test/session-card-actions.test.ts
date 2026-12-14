import { describe, expect, it } from 'vitest'
import { agentRef, exposureNeedsConfirm, sessionCardActions, type SessionInfo } from '@workerdeck/protocol'

type Card = Parameters<typeof sessionCardActions>[0]

function card(over: Partial<Card>): Card {
  return { status: 'idle', capabilities: undefined, ...over } as Card
}

describe('sessionCardActions', () => {
  it('offers only a new conversation to an unnamed session without goals or sleep', () => {
    expect([...sessionCardActions(card({}), true)]).toEqual(['newConversation'])
    expect([...sessionCardActions(card({ status: 'closed' }), true)]).toEqual([])
  })

  it('pauses an active goal and resumes a paused one only when the engine can pause', () => {
    const capabilities = { goals: { pause: true, budget: false } } as SessionInfo['capabilities']
    const active = sessionCardActions(card({ capabilities, goal: { state: 'active' } as SessionInfo['goal'] }), false)
    expect(active.has('pauseGoal') && active.has('clearGoal') && !active.has('resumeGoal')).toBe(true)
    const paused = sessionCardActions(card({ capabilities, goal: { state: 'paused' } as SessionInfo['goal'] }), false)
    expect(paused.has('resumeGoal')).toBe(true)
    const noPause = { goals: { pause: false, budget: false } } as SessionInfo['capabilities']
    expect(sessionCardActions(card({ capabilities: noPause, goal: { state: 'active' } as SessionInfo['goal'] }), false).has('pauseGoal')).toBe(false)
  })

  it('offers team moves by role', () => {
    const solo = { id: 'a', name: 'A' } as SessionInfo['agent']
    expect(sessionCardActions(card({ agent: solo }), true).has('addToTeam')).toBe(true)
    expect(sessionCardActions(card({ agent: solo }), false).has('addToTeam')).toBe(false)
    const member = { id: 'b', name: 'B', lead: 'a' } as SessionInfo['agent']
    const m = sessionCardActions(card({ agent: member }), true)
    expect(m.has('leaveTeam') && !m.has('addToTeam')).toBe(true)
    const lead = { id: 'a', name: 'A', leads: true } as SessionInfo['agent']
    const l = sessionCardActions(card({ agent: lead }), true)
    expect(l.has('dissolveTeam') && !l.has('addToTeam') && l.has('changeAvatar')).toBe(true)
    expect(m.has('expose') && l.has('expose')).toBe(true)
    expect(sessionCardActions(card({}), true).has('expose')).toBe(false)
  })
})

describe('exposure', () => {
  it('asks before a full exposure of an agent that runs without asking', () => {
    expect(exposureNeedsConfirm('full', 'bypassPermissions')).toBe(true)
    expect(exposureNeedsConfirm('full', 'dontAsk')).toBe(true)
    expect(exposureNeedsConfirm('full', 'default')).toBe(false)
    expect(exposureNeedsConfirm('peek', 'bypassPermissions')).toBe(false)
  })

  it('carries a set exposure on the agent ref, never off', () => {
    const base = { id: 'a', name: 'A', createdAt: 0, updatedAt: 0, config: {} }
    expect(agentRef({ ...base, exposure: 'peek' }).exposure).toBe('peek')
    expect(agentRef({ ...base, exposure: 'off' }).exposure).toBeUndefined()
  })
})
