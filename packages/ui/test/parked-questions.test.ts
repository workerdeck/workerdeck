import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { ParkedQuestion } from '@workerdeck/protocol'
import { initialTranscriptState } from '@workerdeck/react'
import { ParkedQuestions } from '../src/components/agent/ParkedQuestions.tsx'
import { StatusBar } from '../src/components/agent/StatusBar.tsx'
import { terminalBlocks, type ToolCallItem } from '../src/components/terminal/blocks.ts'
import { chooseOption, packAnswer, parkedTitle } from '../src/lib/parked-questions.ts'

const pack: ParkedQuestion = {
  id: 'q3',
  state: 'open',
  askedBy: { sessionId: 'a', name: 'Builder' },
  askedAt: 1,
  updatedBy: { sessionId: 'b', name: 'Scout' },
  updatedAt: 5,
  items: [
    { header: 'Cache', question: 'Which database?', options: [{ label: 'SQLite' }, { label: 'Postgres' }] },
    { header: 'Scope', question: 'Which files?', options: [] },
  ],
}

describe('parked questions', () => {
  it('replaces a single choice, toggles multiple choices and preserves a note', () => {
    const first = chooseOption({ choices: [], text: 'local' }, 'SQLite')
    expect(chooseOption(first, 'Postgres')).toEqual({ choices: ['Postgres'], text: 'local' })
    const both = chooseOption(first, 'Postgres', true)
    expect(both.choices).toEqual(['SQLite', 'Postgres'])
    expect(chooseOption(both, 'SQLite', true).choices).toEqual(['Postgres'])
  })

  it('requires a complete pack, includes the edit revision and sends no skipped data', () => {
    const skip = { choices: ['SQLite'], text: 'old', skipped: true as const }
    expect(packAnswer(pack, [skip])).toBeUndefined()
    expect(packAnswer(pack, [skip, { choices: [], text: '  ' }])).toBeUndefined()
    expect(packAnswer(pack, [skip, { choices: [], text: ' docs ' }])).toEqual({
      updatedAt: 5,
      items: [
        { choices: [], skipped: true },
        { choices: [], text: 'docs' },
      ],
    })
  })

  it('keeps the count accessible when the dock is hidden and shows the editor on reopen', () => {
    const props = { open: [pack], onReopen: () => {}, onMinimize: () => {}, onAnswer: () => {} }
    const minimized = renderToStaticMarkup(createElement(ParkedQuestions, { ...props, minimized: true }))
    expect(minimized).toContain('? 1 question')
    expect(minimized).not.toContain('SQLite')
    expect(
      renderToStaticMarkup(createElement(ParkedQuestions, { ...props, blocking: true, open: [pack, { ...pack, id: 'q4' }] })),
    ).toContain('? 2 questions')
    expect(renderToStaticMarkup(createElement(ParkedQuestions, { ...props, minimized: true, open: [] }))).toBe('')
    const card = renderToStaticMarkup(createElement(ParkedQuestions, props))
    expect(card).toContain('edited by Scout')
    expect(card).toContain('SQLite')
    expect(card).not.toContain('(recommended)')
    const marked = { ...pack, items: [{ ...pack.items[0]!, options: [{ label: 'SQLite (Recommended)' }, { label: 'Postgres' }] }] }
    const markedCard = renderToStaticMarkup(createElement(ParkedQuestions, { ...props, open: [marked] }))
    expect(markedCard).toMatch(/SQLite <span[^>]*data-tone="blue"[^>]*>\(recommended\)</)
    expect(markedCard.match(/\(recommended\)/gi)).toHaveLength(1)
    expect(card).not.toContain('Esc to minimize')
    expect(card).toContain('data-tone="faint">Next')
    const state = { ...initialTranscriptState, questions: [pack] }
    expect(card).not.toContain('Open parked questions')
    expect(renderToStaticMarkup(createElement(StatusBar, { state }))).not.toContain('Open parked questions')
  })

  it('keeps the parking receipt separate from adjacent tool calls', () => {
    const item: ToolCallItem = {
      id: 'ask',
      kind: 'tool_call',
      name: 'mcp__workerdeck__question_ask',
      input: { items: pack.items },
      status: 'settled',
      parentToolUseId: null,
      result: { text: 'Parked as q3. Keep working; the answer arrives as a message.', isError: false },
    }
    expect(parkedTitle(item)).toBe('Parked q3: Cache')
    expect(parkedTitle({ ...item, input: null })).toBeUndefined()
    expect(terminalBlocks([item, { ...item, id: 'read', name: 'Read' }])).toHaveLength(2)
  })
})
