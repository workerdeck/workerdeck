import { describe, expect, it } from 'vitest'
import { applyEvent, initialTranscriptState, rateLimitWindows } from '../src/lib/transcript.ts'
import { mergeUsage, usageInfos } from '@workerdeck/protocol'
import type { ProfileUsage, RateLimitInfo } from '@workerdeck/protocol'

function info(utilization: number, extra: Partial<RateLimitInfo> = {}): RateLimitInfo {
  return {
    status: 'allowed',
    rateLimitType: 'five_hour',
    utilization,
    ...extra,
  }
}

describe('mergeUsage', () => {
  it('is empty when neither side has reported', () => {
    expect(mergeUsage({}, undefined)).toEqual({})
    expect(usageInfos(undefined)).toBeUndefined()
  })

  it("stands the session's own reading up when the gateway holds nothing", () => {
    const merged = mergeUsage({ rateLimits: { five_hour: info(40) }, updatedAt: 1_000 }, undefined)
    expect(merged).toEqual({ five_hour: { info: info(40), updatedAt: 1_000 } })
  })

  it('prefers the profile reading over the session it came from', () => {
    const profile: ProfileUsage = { five_hour: { info: info(70), updatedAt: 5_000 } }
    const merged = mergeUsage({ rateLimits: { five_hour: info(40) }, updatedAt: 1_000 }, profile)
    expect(merged.five_hour).toEqual({ info: info(70), updatedAt: 5_000 })
  })

  it('prefers the profile reading even when the session state looks newer', () => {
    const profile: ProfileUsage = { five_hour: { info: info(70), updatedAt: 5_000 } }
    const merged = mergeUsage({ rateLimits: { five_hour: info(40), seven_day: info(12) }, updatedAt: 9_000 }, profile)
    expect(merged.five_hour.info.utilization).toBe(70)
    expect(merged.seven_day).toEqual({ info: info(12), updatedAt: 9_000 })
  })

  it('carries the inferred-reset flag through untouched', () => {
    const profile: ProfileUsage = {
      five_hour: { info: info(0), updatedAt: 5_000, inferredReset: true },
    }
    const merged = mergeUsage({ rateLimits: { five_hour: info(93) }, updatedAt: 5_000 }, profile)
    expect(merged.five_hour.inferredReset).toBe(true)
    expect(merged.five_hour.updatedAt).toBe(5_000)
  })

  it('dates a session-only window with 0 when the transcript has no clock', () => {
    const merged = mergeUsage({ rateLimits: { five_hour: info(40) } }, undefined)
    expect(merged.five_hour.updatedAt).toBe(0)
  })

  it('flattens back to the shape every existing meter reads', () => {
    const merged = mergeUsage({ rateLimits: { seven_day: info(12) }, updatedAt: 1 }, { five_hour: { info: info(70), updatedAt: 5_000 } })
    expect(usageInfos(merged)).toEqual({ five_hour: info(70), seven_day: info(12) })
  })
})

describe('rateLimitWindows', () => {
  it('preserves a warning and overage across a reset-only reading on the transcript and profile', () => {
    const warning = { status: 'allowed_warning', rateLimitType: 'seven_day', isUsingOverage: true, resetsAt: 1_900_000_000 }
    const poll = { status: 'unknown', rateLimitType: 'seven_day', resetsAt: warning.resetsAt }
    const state = applyEvent(initialTranscriptState, { type: 'rate_limit', info: warning, seq: 1, ts: 1000 })
    const next = applyEvent(state, { type: 'rate_limit', info: poll, seq: 2, ts: 2000 })
    expect(next.rateLimits?.seven_day).toEqual(warning)
    expect(next.rateLimitsUpdatedAt).toBe(1000)
    expect(mergeUsage({ rateLimits: state.rateLimits, updatedAt: 1000 }, { seven_day: { info: poll, updatedAt: 2000 } }).seven_day).toEqual(
      {
        info: warning,
        updatedAt: 1000,
      },
    )
  })

  it('keeps weekly status and reset readings without requiring a session limit', () => {
    const weekly = { status: 'allowed', resetsAt: 1_800_000_000 }
    const fable = { status: 'rejected' }
    expect(
      rateLimitWindows({
        rateLimits: { seven_day_fable: fable, seven_day: weekly, overage: { status: 'allowed' } },
        rateLimitsUpdatedAt: 1_000,
      }),
    ).toEqual([
      { key: 'seven_day', info: weekly, updatedAt: 1_000 },
      { key: 'seven_day_fable', info: fable, updatedAt: 1_000 },
    ])
  })

  it('does not invent absent windows', () => {
    expect(rateLimitWindows({})).toEqual([])
  })
})
