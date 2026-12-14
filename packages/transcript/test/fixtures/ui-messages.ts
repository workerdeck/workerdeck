import type { UIMessageLike } from '../../src/ai-sdk.ts'

export const conversation = [
  { id: 'system', role: 'system', parts: [{ type: 'text', text: 'Example' }] },
  {
    id: 'u',
    role: 'user',
    parts: [
      { type: 'file', mediaType: 'image/png', filename: 'sample.png', url: 'https://example.org/sample.png' },
      { type: 'text', text: 'Sample' },
    ],
  },
  {
    id: 'a',
    role: 'assistant',
    parts: [
      { type: 'step-start' },
      { type: 'reasoning', text: 'Checking', state: 'streaming' },
      { type: 'text', text: 'Partial', state: 'streaming' },
      { type: 'file', mediaType: 'application/pdf', filename: 'sample.pdf', url: 'https://example.org/sample.pdf' },
      { type: 'source-url', sourceId: 'url', title: 'Source', url: 'https://example.org' },
      { type: 'source-document', sourceId: 'doc', title: 'Document', mediaType: 'text/plain' },
      { type: 'data-progress', id: 'progress', data: { percent: 80 } },
      { type: 'steering-message', id: 's', parts: [{ type: 'text', text: 'Update' }] },
    ],
  },
] as const satisfies readonly UIMessageLike[]

export const calls = [
  { type: 'tool-read', state: 'input-streaming', rawInput: '{"f' },
  { type: 'tool-read', state: 'input-available', input: { file: 'a.txt' } },
  {
    type: 'dynamic-tool',
    toolName: 'read',
    title: 'Read file',
    state: 'approval-requested',
    approval: { id: 'ask', requestReason: 'File access' },
  },
  { type: 'tool-read', state: 'approval-responded', approval: { id: 'yes', approved: true } },
  { type: 'tool-read', state: 'approval-responded', approval: { id: 'no', approved: false, reason: 'Skipped' } },
  { type: 'dynamic-tool', toolName: 'read', state: 'output-available', output: 'partial', preliminary: true },
  { type: 'tool-read', state: 'output-available', output: { lines: 3 } },
  { type: 'tool-read', state: 'output-error', errorText: 'Missing' },
  { type: 'tool-read', state: 'output-denied', approval: { id: 'deny', approved: false, reason: 'Private' } },
] as const
