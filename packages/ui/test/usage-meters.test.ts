import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { UsageWindowRow } from '@workerdeck/protocol'
import { UsageMeters } from '../src/components/agent/UsageMeters.tsx'

function render(windows: UsageWindowRow[], usesSetupToken = false): string {
  return renderToStaticMarkup(createElement(UsageMeters, { windows, usesSetupToken, now: 1_800_000_000_000 }))
}

describe('UsageMeters', () => {
  it('shows the reset and status without a bar or percentage for an unknown weekly reading', () => {
    const html = render([{ key: 'seven_day', info: { status: 'allowed', resetsAt: 1_800_003_600 } }], true)
    expect(html).toContain('Weekly')
    expect(html).toContain('Resets in')
    expect(html).toContain('Allowed')
    expect(html).toContain('Usage unavailable')
    expect(html).toContain('Claude setup token')
    expect(html).not.toContain('% used')
    expect(html).not.toContain('width:')
    expect(html).not.toContain('5-hour')
    expect(html).not.toContain('Fable')
  })

  it('distinguishes a blocked model from a reported zero', () => {
    const html = render([
      { key: 'seven_day', info: { status: 'allowed', utilization: 0 } },
      { key: 'seven_day_fable', info: { status: 'rejected' } },
    ])
    expect(html).toContain('0% used')
    expect(html).toContain('Weekly · Fable')
    expect(html).toContain('Limit reached')
    expect(html).not.toContain('setup token')
  })

  it('explains a connected account even before the first push', () => {
    expect(render([], true)).toContain('Claude setup token')
    expect(render([])).not.toContain('setup token')
  })
})
