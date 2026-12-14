import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PULSE_REST } from '../src/components/agent/pulse.tsx'
import type { TranscriptItem } from '@workerdeck/react'
import { ThinkingRow, ToolMark } from '../src/components/terminal/items.tsx'
import { DrawnMarksProvider, LiveThoughtsProvider, RowMark, todoMarkName, toolMarkName } from '../src/components/terminal/row-mark.tsx'

function draw(node: ReactNode, drawn: boolean): string {
  return renderToStaticMarkup(createElement(DrawnMarksProvider, { value: drawn }, node))
}

describe('toolMarkName', () => {
  it('lets a failure win over every other state', () => {
    expect(toolMarkName({ busy: true, failed: true })).toBe('tool-failed')
    expect(toolMarkName({ busy: false, failed: true })).toBe('tool-failed')
  })

  it('tells a call waiting on approval from one that runs', () => {
    expect(toolMarkName({ busy: true, failed: false, waiting: true })).toBe('tool-waiting')
    expect(toolMarkName({ busy: true, failed: false })).toBe('tool-running')
  })

  it('is done once nothing is busy, whatever it waited on', () => {
    expect(toolMarkName({ busy: false, failed: false, waiting: true })).toBe('tool-done')
  })
})

describe('todoMarkName', () => {
  it('names one mark per checklist status', () => {
    expect(todoMarkName('pending')).toBe('todo-pending')
    expect(todoMarkName('in_progress')).toBe('todo-in_progress')
    expect(todoMarkName('completed')).toBe('todo-completed')
  })
})

describe('RowMark', () => {
  it('draws the classic glyph untouched without the provider', () => {
    expect(renderToStaticMarkup(createElement(RowMark, { name: 'text', children: '●' }))).toBe('●')
    expect(draw(createElement(RowMark, { name: 'result', children: '⎿' }), false)).toBe('⎿')
  })

  it('draws the named art when the host asks for drawn marks', () => {
    const html = draw(createElement(RowMark, { name: 'text', children: '●' }), true)
    expect(html).toContain('<svg class="term-rowmark" data-mark="text"')
    expect(html).not.toContain('●')
  })
})

describe('ToolMark', () => {
  it('keeps the classic dot and pulse, whatever the outcome', () => {
    expect(draw(createElement(ToolMark, { busy: false, failed: true }), false)).toBe('●')
    expect(draw(createElement(ToolMark, { busy: false, failed: false }), false)).toBe('●')
    expect(draw(createElement(ToolMark, { busy: true, failed: false }), false)).toBe(PULSE_REST)
  })

  it('draws a different shape per state', () => {
    expect(draw(createElement(ToolMark, { busy: false, failed: false }), true)).toContain('data-mark="tool-done"')
    expect(draw(createElement(ToolMark, { busy: false, failed: true }), true)).toContain('data-mark="tool-failed"')
    expect(draw(createElement(ToolMark, { busy: true, failed: false, waiting: true }), true)).toContain('data-mark="tool-waiting"')
  })

  it('moves only the running mark', () => {
    expect(draw(createElement(ToolMark, { busy: true, failed: false }), true)).toContain('term-rowmark-run')
    expect(draw(createElement(ToolMark, { busy: false, failed: false }), true)).not.toContain('term-rowmark-run')
  })
})

describe('the thinking mark', () => {
  const thought: Extract<TranscriptItem, { kind: 'thinking' }> = {
    kind: 'thinking',
    id: 'streaming-thinking',
    text: 'hm',
    parentToolUseId: null,
  }
  function thinking(status: 'running' | 'idle', drawn = true): string {
    return draw(
      createElement(LiveThoughtsProvider, { state: { status, items: [thought] }, children: createElement(ThinkingRow, { item: thought }) }),
      drawn,
    )
  }

  it('breathes while its thought is live', () => {
    expect(thinking('running')).toContain('data-mark="thinking-live"')
    expect(thinking('running')).toContain('term-rowmark-breath')
  })

  it('rests once the turn is over', () => {
    expect(thinking('idle')).toContain('data-mark="thinking"')
    expect(thinking('idle')).not.toContain('term-rowmark-breath')
  })

  it('stays the classic glyph with the marks off, live or not', () => {
    expect(thinking('running', false)).toContain('✻')
    expect(thinking('running', false)).not.toContain('<svg')
  })
})
