import type { SessionInfo } from '@workerdeck/protocol'
import { describe, expect, it } from 'vitest'
import { agentStatus, WAITING_FOR_APPROVAL } from '../src/lib/agent-status.ts'

function info(patch: Record<string, unknown> = {}): SessionInfo {
  return { status: 'idle', pendingPermissionCount: 0, ...patch } as SessionInfo
}

describe('agentStatus', () => {
  it('is idle with no text when nothing runs', () => {
    expect(agentStatus(info())).toEqual({ state: 'idle', text: '' })
    expect(agentStatus(info({ status: 'failed' }))).toEqual({ state: 'idle', text: '' })
    expect(agentStatus(info({ status: 'closed', activity: { text: 'Reading a.ts', since: 5 } }))).toEqual({ state: 'idle', text: '' })
  })

  it('reads the activity the gateway folded while working', () => {
    expect(agentStatus(info({ status: 'running', activity: { text: 'Reading a.ts', since: 5 } }))).toEqual({
      state: 'working',
      text: 'Reading a.ts',
      since: 5,
    })
  })

  it('falls back to a plain word without an activity', () => {
    expect(agentStatus(info({ status: 'running' }))).toEqual({ state: 'working', text: 'Working' })
    expect(agentStatus(info({ status: 'starting' }))).toEqual({ state: 'working', text: 'Starting' })
  })

  it('waits for approval on a pending permission, keeping the since', () => {
    expect(agentStatus(info({ status: 'running', pendingPermissionCount: 1, activity: { text: 'Running tests', since: 7 } }))).toEqual({
      state: 'attention',
      text: WAITING_FOR_APPROVAL,
      since: 7,
    })
    expect(agentStatus(info({ status: 'awaiting_approval' }))).toEqual({ state: 'attention', text: WAITING_FOR_APPROVAL })
  })

  it('counts pending and parked questions while real approvals win', () => {
    const polled = info({ pendingPermissionCount: 2, pendingQuestionCount: 2, openQuestions: 1 })
    expect(agentStatus(polled)).toEqual({ state: 'attention', text: 'Asking a question', questionCount: 3 })
    expect(agentStatus(polled, { pendingPermissionCount: 2, pendingQuestionCount: 1 })).toEqual({
      state: 'attention',
      text: WAITING_FOR_APPROVAL,
      questionCount: 2,
    })
    expect(agentStatus(polled, { pendingPermissionCount: 0, openQuestions: 0 })).toEqual({ state: 'idle', text: '' })
  })

  it('lets live readings win over the polled info', () => {
    const polled = info({ status: 'idle', activity: { text: 'Old', since: 1 } })
    expect(agentStatus(polled, { status: 'running', activity: { text: 'Editing b.ts', since: 9 } })).toEqual({
      state: 'working',
      text: 'Editing b.ts',
      since: 9,
    })
    expect(agentStatus(info({ status: 'running', pendingPermissionCount: 1 }), { pendingPermissionCount: 0 }).state).toBe('working')
    expect(agentStatus(info({ status: 'running', activity: { text: 'Old', since: 1 } }), { activity: null })).toEqual({
      state: 'working',
      text: 'Working',
    })
  })
})
