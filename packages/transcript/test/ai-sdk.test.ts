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
