import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { fromClaudeCode } from '../src/claude-code.ts'

const jsonl = readFileSync(new URL('./fixtures/session.jsonl', import.meta.url), 'utf8')
const records = jsonl
  .trim()
  .split('\n')
  .map((line): unknown => JSON.parse(line))

it('nests agent work through the parent chain or agent result and merges patches and images', () => {
  const transcript = fromClaudeCode(jsonl)
  expect(fromClaudeCode(records)).toEqual(transcript)
  expect(transcript.items).toMatchObject([
    { kind: 'message', role: 'user', text: 'Example', at: Date.UTC(2026, 0, 1) },
    { kind: 'reasoning', text: 'Check' },
    { kind: 'message', role: 'assistant', text: 'Checking' },
    { kind: 'tool', id: 'delegate', name: 'Agent', status: 'done', output: { text: 'Complete' } },
    {
      kind: 'tool',
      id: 'edit',
      name: 'Edit',
      parentId: 'delegate',
      input: { file_path: 'sample.txt' },
      status: 'done',
      endedAt: Date.UTC(2026, 0, 1, 0, 0, 1),
      patch: { path: 'sample.txt', kind: 'update', hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-a', '+b'] }] },
      output: { text: 'Edited', images: [{ url: 'data:image/png;base64,YWJj', mediaType: 'image/png' }] },
    },
    { kind: 'message', text: 'Edited', parentId: 'delegate' },
    { kind: 'message', text: 'Checked', parentId: 'delegate' },
    { kind: 'compaction', tokensBefore: 100, tokensAfter: 50 },
    { kind: 'turn-end', durationMs: 1000 },
  ])
})

it('keeps tool ids and order stable as results arrive', () => {
  const partial = fromClaudeCode(records.slice(0, 3))
  expect(partial.items.slice(-2)).toMatchObject([
    { id: 'delegate', status: 'running' },
    { id: 'edit', status: 'running', parentId: 'delegate' },
  ])
  expect(partial.items.map((i) => i.id)).toEqual(
    fromClaudeCode(jsonl)
      .items.slice(0, 5)
      .map((i) => i.id),
  )
})

it('handles parallel calls, explicit parents and errors logged before their call', () => {
  const transcript = fromClaudeCode([
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'failed', is_error: true, content: 'Missing' }] } },
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', id: 'task', name: 'Task' },
          { type: 'tool_use', id: 'other', name: 'Task' },
        ],
      },
    },
    {
      type: 'assistant',
      isSidechain: true,
      parent_tool_use_id: 'task',
      message: { content: [{ type: 'tool_use', id: 'failed', name: 'Read' }] },
    },
  ])
  expect(transcript.items).toMatchObject([
    { id: 'task' },
    { id: 'other' },
    { id: 'failed', parentId: 'task', status: 'error', error: 'Missing' },
  ])
})

it('skips malformed lines, metadata, orphaned results and unknown records', () => {
  expect(fromClaudeCode('not JSON\nnull\n' + jsonl + '{"type":')).toEqual(fromClaudeCode(jsonl))
  expect(
    fromClaudeCode([
      false,
      [],
      null,
      { type: 'attachment', message: { content: 'hidden' } },
      { type: 'user', isMeta: true, message: { content: 'hidden' } },
      {
        type: 'user',
        message: {
          content: [
            1,
            null,
            { type: 'text', text: 2 },
            { type: 'tool_result', tool_use_id: 'missing' },
            { type: 'image', source: {} },
            { type: 'unknown' },
          ],
        },
      },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 1, name: 'bad' }] } },
    ]),
  ).toEqual({ items: [] })
})

it('does not guess which parallel Agent owns an ambiguous sidechain', () => {
  const { items } = fromClaudeCode([
    {
      type: 'assistant',
      uuid: 'both',
      message: {
        content: [
          { type: 'tool_use', id: 'one', name: 'Agent' },
          { type: 'tool_use', id: 'two', name: 'Agent' },
        ],
      },
    },
    { type: 'assistant', isSidechain: true, parentUuid: 'both', message: { content: 'Unknown' } },
    { type: 'assistant', isSidechain: true, parentUuid: 'both', agentId: 'helper', message: { content: 'Known' } },
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'one', content: 'Done' }] },
      toolUseResult: { agentId: 'helper' },
    },
  ])
  expect(items[2].parentId).toBeUndefined()
  expect(items[3].parentId).toBe('one')
})
