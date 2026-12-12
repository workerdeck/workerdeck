import { describe, expect, it } from 'vitest'
import type { SessionInfo } from '@workerdeck/protocol'
import { liveCardStatus } from '../src/lib/live-card-status.ts'

const base: SessionInfo = { id: 's', status: 'idle', cwd: '/w', createdAt: 0, lastSeq: 0, pendingPermissionCount: 0 }
const label = { text: 'Waiting on CI', setAt: 0 }

describe('liveCardStatus', () => {
  it('shows the activity while working, over the agent label', () => {
    const info: SessionInfo = { ...base, status: 'running', statusLabel: label, activity: { text: 'Reading a.ts', since: 1 } }
    expect(liveCardStatus(info)).toEqual({ text: 'Reading a.ts…', source: 'state', state: 'working' })
    expect(liveCardStatus({ ...info, activity: undefined })?.text).toBe('Working…')
    expect(liveCardStatus({ ...info, activity: { text: 'Reading a-very-long-name…', since: 1 } })?.text).toBe('Reading a-very-long-name…')
  })

  it('says it waits for approval', () => {
    expect(liveCardStatus({ ...base, status: 'running', pendingPermissionCount: 1 })).toEqual({
      text: 'Waiting for approval',
      source: 'state',
      state: 'attention',
    })
  })

  it('shows only the agent label when idle, else nothing', () => {
    expect(liveCardStatus({ ...base, statusLabel: label })).toEqual({ text: 'Waiting on CI', source: 'label', state: 'idle' })
    expect(liveCardStatus({ ...base, title: 'A title', checklist: [{ text: 'Task', status: 'in_progress' }] })).toBeUndefined()
  })
})
