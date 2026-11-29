import { describe, expect, it } from 'vitest'
import type { ContextUsage } from '@workerdeck/protocol'
import { EventLog } from '../src/lib/event-log.ts'

const usage: ContextUsage = { categories: [], totalTokens: 150_000, maxTokens: 200_000, percentage: 75 }

describe('EventLog.carryContext', () => {
  it('seeds an empty log with a replayable reading that is not activity', () => {
    const log = new EventLog()
    log.carryContext(usage)
    expect(log.contextUsage).toEqual({ totalTokens: 150_000, maxTokens: 200_000, percentage: 75 })
    expect(log.events.map((event) => event.type)).toEqual(['context_usage'])
    expect(log.lastActivityAt).toBeUndefined()
    expect(log.activityCount).toBe(0)
  })

  it('never overwrites a reading the engine already reported', () => {
    const log = new EventLog()
    const fresh: ContextUsage = { ...usage, totalTokens: 10_000, percentage: 5 }
    log.append({ type: 'context_usage', usage: fresh })
    log.carryContext(usage)
    expect(log.context).toEqual(fresh)
    expect(log.events).toHaveLength(1)
  })
})
