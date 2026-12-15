import { describe, expect, it } from 'vitest'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { byModelFromSdk, modelOptionsFromSdk, normalizeSdkMessage, rateLimitEventsFromUsage } from '../src/lib/normalize.ts'

describe('modelOptionsFromSdk', () => {
  const reported = [
    {
      value: 'default',
      resolvedModel: 'claude-opus-5[1m]',
      displayName: 'Default (recommended)',
      description: 'Opus 5 with 1M context',
    },
    {
      value: 'opus[1m]',
      resolvedModel: 'claude-opus-5[1m]',
      displayName: 'Opus (1M context)',
    },
    { value: 'claude-fable-5-1[1m]', resolvedModel: 'claude-fable-5-1', displayName: 'Fable' },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet' },
    { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku' },
  ]

  it("names each row with its version, in capability order, carrying resolvedModel and dropping the CLI's 'default' row", () => {
    expect(modelOptionsFromSdk(reported).map(({ value, resolvedModel, displayName }) => [value, resolvedModel, displayName])).toEqual([
      ['claude-fable-5-1[1m]', 'claude-fable-5-1', 'Fable 5.1'],
      ['opus[1m]', 'claude-opus-5[1m]', 'Opus 5'],
      ['sonnet', 'claude-sonnet-5', 'Sonnet 5'],
      ['haiku', 'claude-haiku-4-5-20251001', 'Haiku 4.5'],
    ])
  })

  it('marks the newest of each family primary and files older versions behind it', () => {
    const withOlder = [
      ...reported,
      { value: 'claude-fable-5[1m]', resolvedModel: 'claude-fable-5', displayName: 'Fable 5' },
      { value: 'claude-opus-4-8', resolvedModel: 'claude-opus-4-8', displayName: 'Opus 4.8' },
      { value: 'claude-sonnet-4-6', resolvedModel: 'claude-sonnet-4-6', displayName: 'Sonnet 4.6' },
    ]
    const options = modelOptionsFromSdk(withOlder)
    expect(options.filter((m) => m.primary).map((m) => m.displayName)).toEqual(['Fable 5.1', 'Opus 5', 'Sonnet 5', 'Haiku 4.5'])
    expect(options.filter((m) => !m.primary).map((m) => m.displayName)).toEqual(['Fable 5', 'Opus 4.8', 'Sonnet 4.6'])
  })

  it("keeps the CLI's name when a derived one would be ambiguous", () => {
    const options = modelOptionsFromSdk([
      { value: 'opus[1m]', resolvedModel: 'claude-opus-5[1m]', displayName: 'Opus (1M context)' },
      { value: 'opus', resolvedModel: 'claude-opus-5', displayName: 'Opus' },
    ])
    expect(options.map((m) => m.displayName)).toEqual(['Opus (1M context)', 'Opus'])
  })

  it('reads an absent effort report as none, and keeps an explicit capability open', () => {
    const options = modelOptionsFromSdk([
      { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku' },
      { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', supportsEffort: true },
    ])
    expect(options.map((m) => m.reasoningEfforts)).toEqual([undefined, []])
  })

  it('leaves an unrecognised id alone, and visible', () => {
    const options = modelOptionsFromSdk([{ value: 'internal-preview', displayName: 'Preview' }])
    expect(options).toEqual([
      {
        value: 'internal-preview',
        resolvedModel: undefined,
        displayName: 'Preview',
        description: undefined,
        primary: true,
        reasoningEfforts: [],
      },
    ])
  })
})

describe('rateLimitEventsFromUsage', () => {
  it('turns the plan windows into rate_limit events', () => {
    const events = rateLimitEventsFromUsage({
      rate_limits_available: true,
      rate_limits: {
        five_hour: { utilization: 18, resets_at: '2026-08-05T12:00:00.000Z' },
        seven_day: { utilization: 61, resets_at: null },
        model_scoped: [{ display_name: 'Fable', utilization: 94 }],
      },
    })
    expect(events).toEqual([
      {
        type: 'rate_limit',
        info: {
          status: 'allowed',
          rateLimitType: 'five_hour',
          utilization: 18,
          resetsAt: Date.parse('2026-08-05T12:00:00.000Z') / 1000,
        },
      },
      { type: 'rate_limit', info: { status: 'allowed', rateLimitType: 'seven_day', utilization: 61 } },
      {
        type: 'rate_limit',
        info: { status: 'allowed', rateLimitType: 'seven_day_fable', utilization: 94 },
      },
    ])
  })

  it('reports nothing rather than zero for a window with no utilization', () => {
    // A window the CLI names but has no number for is unknown; 0% would read as "plenty left".
    expect(rateLimitEventsFromUsage({ rate_limits_available: false, rate_limits: null })).toEqual([])
    expect(rateLimitEventsFromUsage({})).toEqual([])
    expect(
      rateLimitEventsFromUsage({
        rate_limits_available: true,
        rate_limits: { five_hour: { utilization: null }, seven_day: null },
      }),
    ).toEqual([])
  })

  it('keeps a weekly reset without a percentage and skips malformed model names independently', () => {
    const resets_at = '2026-12-20T04:00:00Z'
    expect(
      rateLimitEventsFromUsage({
        rate_limits_available: true,
        rate_limits: {
          seven_day: { utilization: null, resets_at },
          seven_day_opus: { utilization: null, resets_at: 'invalid' },
          model_scoped: [
            null,
            { utilization: 42 },
            { display_name: 3, utilization: 42 },
            { display_name: '!!', utilization: 42 },
            { display_name: 'Fable', utilization: 0 },
          ],
        },
      }),
    ).toEqual([
      { type: 'rate_limit', info: { status: 'unknown', rateLimitType: 'seven_day', resetsAt: Date.parse(resets_at) / 1000 } },
      { type: 'rate_limit', info: { status: 'allowed', rateLimitType: 'seven_day_fable', utilization: 0 } },
    ])
  })

  it('prefers a measured model bucket to a duplicate reset-only reading', () => {
    const resets_at = '2026-12-20T04:00:00Z'
    expect(
      rateLimitEventsFromUsage({
        rate_limits_available: true,
        rate_limits: {
          seven_day_opus: { utilization: null, resets_at },
          model_scoped: [{ display_name: 'Opus', utilization: 40 }],
        },
      }),
    ).toEqual([
      {
        type: 'rate_limit',
        info: { status: 'allowed', rateLimitType: 'seven_day_opus', utilization: 40, resetsAt: Date.parse(resets_at) / 1000 },
      },
    ])
  })

  it('does not list a per-model bucket twice under a name it already emitted', () => {
    const events = rateLimitEventsFromUsage({
      rate_limits_available: true,
      rate_limits: {
        seven_day_opus: { utilization: 40 },
        model_scoped: [{ display_name: 'Opus', utilization: 40 }],
      },
    })
    expect(events.map((e) => e.type === 'rate_limit' && e.info.rateLimitType)).toEqual(['seven_day_opus'])
  })
})

describe('byModelFromSdk', () => {
  const entry = {
    inputTokens: 100,
    outputTokens: 20,
    cacheReadInputTokens: 5,
    cacheCreationInputTokens: 7,
    webSearchRequests: 0,
    costUSD: 1,
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
  }

  it("carries the SDK's costBasis, keyed by the canonical model", () => {
    const byModel = byModelFromSdk({ 'claude-opus-5[1m]': { ...entry, costBasis: 'unknown' } })
    expect(byModel?.['claude-opus-5']?.costBasis).toBe('unknown')
  })

  it('leaves the basis absent when the process has not priced the model yet', () => {
    const byModel = byModelFromSdk({ 'claude-sonnet-5': entry })
    expect(byModel?.['claude-sonnet-5']?.costBasis).toBeUndefined()
  })
})

describe('session_writes_lost', () => {
  const lost = (error_code: string, kinds: string[]) =>
    normalizeSdkMessage({
      type: 'system',
      subtype: 'session_writes_lost',
      error_code,
      lost: kinds,
      uuid: 'u',
      session_id: 's',
    } as unknown as SDKMessage)

  it('surfaces a lost transcript as a session error that warns about resume', () => {
    expect(lost('ENOSPC', ['transcript'])).toEqual({
      type: 'session_error',
      message:
        'Claude Code could not save part of the session transcript (the disk is full). Resuming this conversation later may miss part of it.',
    })
  })

  it('names lost config changes without the resume warning', () => {
    expect(lost('EDQUOT', ['global_config'])).toEqual({
      type: 'session_error',
      message: 'Claude Code could not save changes to ~/.claude.json (the disk quota is used up).',
    })
  })
})
