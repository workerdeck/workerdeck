import { expect, it } from 'vitest'
import { fromUIMessages } from '../src/ai-sdk.ts'
import { calls, conversation } from './fixtures/ui-messages.ts'

it('keeps part order and metadata across steps and groups user attachments', () => {
  const live = { state: 'working', since: 42 } as const
  const transcript = fromUIMessages(conversation, { live })
  expect(transcript.live).toEqual(live)
  expect(transcript.items).toMatchObject([
    { kind: 'notice', level: 'info', text: 'Example' },
    {
      kind: 'message',
      role: 'user',
      text: 'Sample',
      attachments: [{ name: 'sample.png', mediaType: 'image/png', url: 'https://example.org/sample.png' }],
    },
    { kind: 'reasoning', text: 'Checking', streaming: true },
    { kind: 'message', role: 'assistant', text: 'Partial', streaming: true },
    { kind: 'file', name: 'sample.pdf', url: 'https://example.org/sample.pdf' },
    { kind: 'file', name: 'Source', url: 'https://example.org' },
    { kind: 'file', name: 'Document' },
    { kind: 'custom', type: 'data-progress', data: { percent: 80 } },
    { kind: 'message', role: 'user', text: 'Update' },
  ])
})

it('tracks every invocation state with one stable call id and only prompts while awaiting approval', () => {
  const snapshots = calls.map((part) =>
    fromUIMessages([
      {
        id: 'a',
        role: 'assistant',
        parts: [{ ...part, toolCallId: 'call' }],
      },
    ]),
  )
  expect(snapshots.flatMap((s) => s.items)).toMatchObject([
    { status: 'pending', input: '{"f' },
    { status: 'running', input: { file: 'a.txt' } },
    { status: 'awaiting-approval', title: 'Read file' },
    { status: 'running' },
    { status: 'denied', error: 'Skipped' },
    { status: 'running', live: 'partial' },
    { status: 'done', output: { text: JSON.stringify({ lines: 3 }, null, 2) } },
    { status: 'error', error: 'Missing' },
    { status: 'denied', error: 'Private' },
  ])
  for (const snapshot of snapshots) {
    expect(snapshot.items).toMatchObject([{ kind: 'tool', id: 'call', name: 'read' }])
  }
  expect(snapshots.flatMap((s) => s.prompts ?? [])).toMatchObject([
    { kind: 'approval', toolId: 'call', id: 'ask', title: 'Read file', detail: 'File access', options: [{ id: 'allow' }, { id: 'deny' }] },
  ])
})

it('retains a text id as the stream completes', () => {
  const partial = fromUIMessages(conversation)
  const final = fromUIMessages([
    {
      id: 'a',
      role: 'assistant',
      parts: [{ type: 'step-start' }, { type: 'reasoning', text: 'Checked' }, { type: 'text', text: 'Complete', state: 'done' }],
    },
  ])
  expect(final.items).toMatchObject([
    { id: partial.items[2].id, streaming: false },
    { id: partial.items[3].id, streaming: false },
  ])
})

it('separates generated ids, steering children and repeated tools while linking approvals', () => {
  const file = { type: 'file', url: 'photo.png', mediaType: 'image/png' } as const
  const tool = { type: 'tool-Read', toolCallId: 'm:0', state: 'approval-requested', approval: { id: 'first' } } as const
  const messages = [
    {
      id: 'm',
      role: 'assistant',
      parts: [
        { type: 'text', text: 'Start' },
        tool,
        { ...tool, toolCallId: '~m:m:0', approval: { id: 'reserved' } },
        { type: 'steering-message', id: 'steer', parts: [{ type: 'text', text: 'Update' }] },
        { type: 'steering-message', id: 'files', parts: [file] },
      ],
    },
    { id: 'm:3', role: 'user', parts: [{ type: 'text', text: 'Another' }] },
    {
      id: 'm',
      role: 'assistant',
      parts: [
        { type: 'text', text: 'Again' },
        { ...tool, approval: { id: 'second' } },
      ],
    },
    { id: 'm%3A3', role: 'user', parts: [file] },
  ] as const
  const { items, prompts } = fromUIMessages(messages)
  expect(items.map((item) => item.id)).toEqual([
    '~m:m:0',
    'm:0',
    '~t:~m:m:0',
    '~m:m:3:0',
    '~m:m:4:files',
    '~m:m%3A3:0',
    '~2:~m:m:0',
    '~2:m:0',
    '~m:m%253A3:files',
  ])
  expect(prompts).toMatchObject([
    { id: 'first', toolId: items[1].id },
    { id: 'reserved', toolId: items[2].id },
    { id: 'second', toolId: items[7].id },
  ])
  expect(fromUIMessages(messages.slice(0, 1)).items).toEqual(items.slice(0, 5))
})

it('skips malformed messages, parts, tool states and future discriminants', () => {
  const malformed = [
    null,
    {},
    { id: 'missing', role: 'assistant' },
    { role: 'invalid', id: 'other', parts: [{ type: 'text', text: 'Bad' }] },
    {
      role: 'assistant',
      id: 'a',
      parts: [
        undefined,
        null,
        3,
        [],
        {},
        { type: 42 },
        { type: 'text', text: {} },
        { type: 'file', mediaType: 42 },
        { type: 'steering-message', parts: 5 },
        { type: 'steering-message', parts: [null, { type: 'steering-message', parts: [] }] },
        { type: 'future', toolCallId: 't', state: 'input-available' },
        { type: 'future', data: 5 },
        { type: 'tool-Bash', toolCallId: 't', state: 'future' },
        { type: 'tool-Bash', state: 'input-available' },
        { type: 'dynamic-tool', toolCallId: 't', state: 'input-streaming' },
        { type: 'tool-Bash', toolCallId: 't', state: 'approval-requested', approval: null },
        { type: 'data-check', data: 5 },
        { type: 'text', text: 'Valid' },
      ],
    },
  ]
  expect(fromUIMessages(malformed as never).items).toMatchObject([
    { kind: 'custom', type: 'data-check', data: 5 },
    { kind: 'message', text: 'Valid' },
  ])
  expect(fromUIMessages(null as never)).toEqual({ items: [] })
})

it('attaches generated images to the first assistant text and leaves documents as files', () => {
  const url = 'data:image/png;base64,iVBORw0KGgo='
  const { items } = fromUIMessages([
    {
      id: 'art',
      role: 'assistant',
      parts: [
        { type: 'file', mediaType: 'image/png', filename: 'chart.png', url },
        { type: 'text', text: 'Chart' },
        { type: 'file', mediaType: 'image/*', url: 'https://example.org/preview' },
        { type: 'file', mediaType: 'application/pdf', filename: 'report.pdf', url: 'https://example.org/report.pdf' },
      ],
    },
  ])
  expect(items).toMatchObject([
    {
      kind: 'message',
      role: 'assistant',
      text: 'Chart',
      attachments: [
        { name: 'chart.png', mediaType: 'image/png', url },
        { mediaType: 'image/*', url: 'https://example.org/preview' },
      ],
    },
    { kind: 'file', name: 'report.pdf', url: 'https://example.org/report.pdf' },
  ])
})

it('keeps the assistant role and normalizes a bare image type on an image-only reply', () => {
  const url = 'data:image/png;base64,iVBORw0KGgo='
  const { items } = fromUIMessages([{ id: 'art', role: 'assistant', parts: [{ type: 'file', mediaType: 'image', url }] }])
  expect(items).toMatchObject([
    { kind: 'message', id: '~m:art:files', role: 'assistant', text: '', attachments: [{ mediaType: 'image/*', url }] },
  ])
})
