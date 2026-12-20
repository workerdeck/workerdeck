import { describe, expect, it } from 'vitest'
import { attentionOf, attentionTitle, qualifyAgent, sameTeam, type SessionInfo } from '@workerdeck/protocol'

const session: SessionInfo = {
  id: 's',
  cwd: '/',
  status: 'idle',
  createdAt: 1,
  lastSeq: 0,
  pendingPermissionCount: 0,
  statusLabel: { text: 'Needs Input', waitingOn: 'human', setAt: 1 },
  openQuestions: 2,
}

describe('parked questions', () => {
  it('ranks questions below approvals and failures and above waiting', () => {
    const failed = { ...session, failure: { message: 'failed', at: 1 } }
    expect(attentionOf({ ...failed, pendingPermissionCount: 1 }).reasons).toEqual(['approval'])
    expect(attentionOf(failed).reasons).toEqual(['failed'])
    expect(attentionOf(session).reasons).toEqual(['question'])
    expect(attentionTitle('question', session)).toBe('2 questions waiting')
    expect(attentionOf({ ...session, openQuestions: 0 }).reasons).toEqual(['blocked'])
  })

  it('requires a shared lead, including across qualified gateways', () => {
    const lead = { id: 'a', name: 'Lead', leads: true as const }
    const member = { id: 'b', name: 'Member', lead: 'a' }
    expect(sameTeam(lead, member)).toBe(true)
    expect(sameTeam(member, lead)).toBe(true)
    expect(sameTeam(member, { ...member, id: 'c' })).toBe(true)
    expect(sameTeam(lead, { ...lead, id: 'd' })).toBe(false)
    expect(sameTeam(undefined, undefined)).toBe(false)
    expect(sameTeam({ id: 'a', name: 'Solo' }, member)).toBe(false)
    expect(sameTeam(qualifyAgent(lead, 'one'), qualifyAgent(member, 'two'))).toBe(false)
    expect(sameTeam(qualifyAgent(lead, 'one'), qualifyAgent({ ...member, lead: 'one:a' }, 'two'))).toBe(true)
  })
})
