import { describe, expect, it } from 'vitest'
import type { TranscriptItem } from '@workerdeck/react'
import { widgetRows } from '../src/lib/widget-calls.ts'

function call(id: string, input: Record<string, unknown>, text?: string, isError = false): TranscriptItem {
  return {
    kind: 'tool_call',
    id,
    name: 'mcp__workerdeck__widget_show',
    input,
    ...(text === undefined ? {} : { result: { text, isError } }),
  } as TranscriptItem
}

describe('widgetRows', () => {
  it('draws a widget at its first call and counts later ones as updates', () => {
    const { calls, drawn } = widgetRows([
      call('a', { title: 'One' }, 'Widget w-0123456789ab v1 "One" is in the chat.'),
      call('b', { title: 'One', id: 'w-0123456789ab' }, 'Widget w-0123456789ab v2 "One" is in the chat.'),
      call('c', { title: 'Two' }),
    ])
    expect(calls.map(({ callId, version, running }) => [callId, version, running])).toEqual([
      ['a', 1, false],
      ['b', 2, false],
      ['c', undefined, true],
    ])
    expect([...drawn.keys()]).toEqual(['a', 'c'])
  })

  it('draws at an update whose first call is no longer here', () => {
    const update = call('b', { title: 'One', id: 'w-0123456789ab' }, 'Widget w-0123456789ab v2')
    expect([...widgetRows([update]).drawn.keys()]).toEqual(['b'])
  })

  it('leaves failed calls and other tools alone, and keeps one empty answer', () => {
    const other = { ...call('x', {}, 'Widget w-0123456789ab v1'), name: 'Bash' } as TranscriptItem
    const rows = widgetRows([call('a', { title: 'x' }, 'Missing widget entry', true), call('b', {}, 'denied'), other])
    expect(rows.calls).toEqual([])
    expect(widgetRows([])).toBe(rows)
  })
})
