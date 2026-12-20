import { describe, expect, it, vi } from 'vitest'
import { SessionRunner } from '../src/index.ts'
import { EventLog } from '../src/lib/event-log.ts'
import { questionDirectoryHandle, type QuestionDirectory } from '../src/lib/question-tool.ts'
import { runSessionTool, sessionToolSpecs, sessionTools } from '../src/lib/session-tools.ts'

const item = { header: 'Database', question: 'Which database?', options: [{ label: 'Postgres' }] }

describe('question tools', () => {
  it('offers all four via both dispatch paths, pins asks to self and forwards targets for edits', async () => {
    const perform = vi.fn(async () => 'ok')
    const sources = { write: false, questions: { perform } }
    const names = ['question_ask', 'question_list', 'question_update', 'question_withdraw']
    expect(sessionToolSpecs(sources).map((spec) => spec.name)).toEqual(names)
    const tools = sessionTools(sources, () => 'me')
    await tools[0]!.run({ items: [item], target: 'other' })
    await tools[1]!.run({ target: 'other' })
    await runSessionTool(sources, 'me', 'question_update', { id: 'q1', target: 'other', context: 'changed' })
    await runSessionTool(sources, 'me', 'question_withdraw', { id: 'q1', target: 'other', reason: 'done' })
    expect(perform.mock.calls).toEqual([
      ['me', { kind: 'ask', items: [item] }],
      ['me', { kind: 'list', target: 'other' }],
      ['me', { kind: 'update', id: 'q1', target: 'other', context: 'changed' }],
      ['me', { kind: 'withdraw', id: 'q1', target: 'other', reason: 'done' }],
    ])
  })

  it('rejects malformed packs, ambiguous options and empty edits before reaching the gateway', async () => {
    const perform = vi.fn(async () => 'ok')
    const sources = { write: false, questions: { perform } }
    for (const items of [
      [],
      Array.from({ length: 5 }, () => ({ ...item })),
      [{ ...item, options: [...item.options, ...item.options] }],
      [{ ...item, header: ' ' }],
    ]) {
      expect(await runSessionTool(sources, 'me', 'question_ask', { items })).toMatchObject({ isError: true })
    }
    expect(await runSessionTool(sources, 'me', 'question_update', { id: 'q2' })).toMatchObject({ isError: true })
    expect(await runSessionTool(sources, 'me', 'question_withdraw', { id: 'q2', reason: ' ' })).toMatchObject({ isError: true })
    expect(perform).not.toHaveBeenCalled()
  })

  it('refuses stale directory handles', async () => {
    let own: QuestionDirectory | undefined = { perform: async () => 'ok' }
    const sources = { write: false, questions: questionDirectoryHandle(() => own) }
    own = undefined
    expect(await runSessionTool(sources, 'me', 'question_list', {})).toMatchObject({ isError: true })
  })

  it('coalesces the open set for replay and reports the ids in session_info', async () => {
    const runner = new SessionRunner({ cwd: '/tmp', questions: { perform: async () => 'ok' } })
    const log = new EventLog()
    runner.subscribe((event) => log.append(event))
    runner.setQuestions([])
    runner.setQuestions([
      { id: 'q7', state: 'open', items: [item], askedBy: { sessionId: runner.id, name: 'Asker' }, askedAt: 1, updatedAt: 1 },
    ])
    expect(runner.info().openQuestions).toBe(1)
    expect((await runner.sessionReport()).openQuestions).toEqual(['q7'])
    expect(log.events.filter((event) => event.type === 'questions')).toHaveLength(1)
    runner.setQuestions([])
    expect(runner.info().openQuestions).toBeUndefined()
    runner.close()
  })
})
