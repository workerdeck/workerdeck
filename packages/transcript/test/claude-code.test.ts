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

it('joins separately dropped subagent files by agent id regardless of file order', () => {
  const main = `{"type":"assistant","uuid":"launch","message":{"content":[{"type":"tool_use","name":"Agent","id":"one"},{"type":"tool_use","name":"Task","id":"two"}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"two"}]},"toolUseResult":{"agentId":"beta","status":"completed"}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"one"}]},"toolUseResult":{"agentId":"alpha","status":"async_launched"}}
{"type":"assistant","message":{"content":[{"type":"tool_use","name":"SendMessage","id":"other"}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"other"}]},"toolUseResult":{"agentId":"alpha"}}`
  const alpha = `{"type":"user","isSidechain":true,"agentId":"alpha","uuid":"start","parentUuid":null,"message":{"content":"Example"}}
{"type":"assistant","isSidechain":true,"agentId":"alpha","uuid":"read","parentUuid":"start","message":{"content":[{"type":"tool_use","name":"Read","id":"inner"}]}}
{"type":"user","isSidechain":true,"agentId":"alpha","uuid":"end","parentUuid":"read","message":{"content":[{"type":"tool_result","tool_use_id":"inner","content":"Done"}]}}`
  const beta = `{"type":"assistant","isSidechain":true,"agentId":"beta","uuid":"reply","message":{"content":"Complete"}}
`
  for (const files of [
    [main, alpha, beta],
    [beta, alpha, main],
  ]) {
    const { items } = fromClaudeCode(files)
    expect(items).toHaveLength(6)
    expect(items).toContainEqual(expect.objectContaining({ id: '~c:start:0', parentId: 'one' }))
    expect(items).toContainEqual(
      expect.objectContaining({ id: 'inner', parentId: 'one', status: 'done', output: expect.objectContaining({ text: 'Done' }) }),
    )
    expect(items).toContainEqual(expect.objectContaining({ id: '~c:reply:0', parentId: 'two' }))
  }
})

it('deduplicates file texts and separates repeated call ids from generated ids', () => {
  expect(fromClaudeCode([jsonl, jsonl])).toEqual(fromClaudeCode(jsonl))
  const call = {
    type: 'assistant',
    uuid: 'm',
    message: {
      content: [
        { type: 'text', text: 'Begin' },
        { type: 'tool_use', id: 'm:0', name: 'Agent' },
      ],
    },
  }
  const result = (agentId: string) => ({
    type: 'user',
    toolUseResult: { agentId },
    message: { content: [{ type: 'tool_result', tool_use_id: 'm:0', content: agentId }] },
  })
  const { items } = fromClaudeCode([
    call,
    result('first'),
    call,
    result('second'),
    { type: 'assistant', agentId: 'second', isSidechain: true, message: { content: 'Nested' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Task', id: '~c:m:0' }] } },
    { type: 'user', parent_tool_use_id: '~c:m:0', message: { content: 'Task' } },
  ])
  expect(items).toMatchObject([
    { id: '~c:m:0' },
    { id: 'm:0', output: { text: 'first' } },
    { id: '~2:~c:m:0' },
    { id: '~2:m:0', output: { text: 'second' } },
    { id: '~l:4:0', parentId: '~2:m:0' },
    { id: '~t:~c:m:0' },
    { parentId: '~t:~c:m:0' },
  ])
})

it('puts failed result text only in error and keeps any images', () => {
  const { items } = fromClaudeCode([
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'read', name: 'Read' }] } },
    {
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'read',
            is_error: true,
            content: [
              { type: 'text', text: 'Missing' },
              { type: 'image', source: { type: 'url', url: 'error.png' } },
            ],
          },
        ],
      },
    },
  ])
  expect(items).toMatchObject([{ status: 'error', error: 'Missing', output: { images: [{ url: 'error.png' }] } }])
  expect(items[0]).not.toHaveProperty('output.text')
})

it('ignores malformed input containers and invalid result flags', () => {
  expect(fromClaudeCode(null as never)).toEqual({ items: [] })
  expect(
    fromClaudeCode([
      { type: 'user', message: { content: { type: 'text', text: 'Bad' } } },
      { type: 'assistant', message: { content: [null, { type: 'tool_use', id: 'read', name: 'Read' }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'read', is_error: 'yes', content: 'Invalid' }] } },
    ]).items,
  ).toMatchObject([{ id: 'read', status: 'running' }])
})
