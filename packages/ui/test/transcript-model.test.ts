import { describe, expect, it } from 'vitest'
import type { ToolItem, TranscriptItem } from '@workerdeck/transcript'
import { terminalBlocks } from '../src/components/terminal/blocks.ts'
import {
  attachmentKey,
  drawnImage,
  inputSummary,
  modelRows,
  promptTool,
  sameValue,
  toolImages,
  toolNote,
  workingLabel,
} from '../src/lib/transcript-model.ts'

function tool(id: string, status: ToolItem['status'], extra: Partial<ToolItem> = {}): ToolItem {
  return { kind: 'tool', id, name: 'search', input: { query: 'rows' }, status, ...extra }
}

function draws(): boolean {
  return true
}

describe('modelRows', () => {
  it('maps every item kind onto a row the terminal renderer draws', () => {
    const items: TranscriptItem[] = [
      { kind: 'message', id: 'u', role: 'user', text: 'hi', author: { id: 'ana', name: 'Ana' }, queued: true },
      { kind: 'message', id: 'a', role: 'assistant', text: 'hello', streaming: true },
      { kind: 'reasoning', id: 'r', text: 'thinking' },
      tool('t', 'done', { output: { text: 'found' } }),
      { kind: 'notice', id: 'n', level: 'warning', text: 'careful' },
      { kind: 'turn-end', id: 'e', error: 'overloaded' },
      { kind: 'compaction', id: 'c', tokensBefore: 9000, tokensAfter: 1200 },
      { kind: 'file', id: 'f', name: 'report.pdf' },
      { kind: 'custom', id: 'x', type: 'chart', data: { points: [1, 2] } },
    ]
    expect(modelRows(items, draws).items).toEqual([
      { kind: 'user', id: 'u', text: 'hi', author: { name: 'Ana', login: 'ana' }, queued: true },
      { kind: 'assistant_text', id: 'a', text: 'hello', streaming: true, parentToolUseId: null },
      { kind: 'thinking', id: 'r', text: 'thinking', parentToolUseId: null },
      {
        kind: 'tool_call',
        id: 't',
        name: 'search',
        input: { query: 'rows' },
        parentToolUseId: null,
        status: 'settled',
        result: { text: 'found', isError: false },
      },
      { kind: 'notice', id: 'n', level: 'info', text: 'careful' },
      { kind: 'turn_result', id: 'e', subtype: 'error', isError: true, durationMs: 0, totalCostUsd: 0, errors: ['overloaded'] },
      { kind: 'compaction', id: 'c', parentToolUseId: null, preTokens: 9000, postTokens: 1200 },
      { kind: 'file_delivered', id: 'f', path: 'report.pdf', bytes: 0 },
      { kind: 'assistant_text', id: 'x', text: '', streaming: false, parentToolUseId: null },
    ])
  })

  it('maps each tool status and keeps a result only once the call ended', () => {
    const statuses: ToolItem['status'][] = ['pending', 'running', 'awaiting-approval', 'done', 'error', 'denied']
    const rows = modelRows(
      statuses.map((status) => tool(status, status, { output: { text: 'out' }, error: 'boom' })),
      draws,
    ).items
    expect(rows.map((row) => (row.kind === 'tool_call' ? [row.status, row.result?.text, row.result?.isError] : undefined))).toEqual([
      ['running', undefined, undefined],
      ['running', undefined, undefined],
      ['running', undefined, undefined],
      ['settled', 'out', false],
      ['failed', 'out\nboom', true],
      ['failed', 'out\nboom', true],
    ])
  })

  it('says a failure once when the output and the error are the same text', () => {
    const rows = modelRows(
      [
        tool('same', 'error', { output: { text: 'exit code 1\n' }, error: 'exit code 1' }),
        tool('only-error', 'error', { error: 'boom' }),
        tool('only-output', 'error', { output: { text: 'out' } }),
      ],
      draws,
    ).items
    expect(rows.map((row) => (row.kind === 'tool_call' ? row.result?.text : undefined))).toEqual(['exit code 1\n', 'boom', 'out'])
  })

  it('gives a repeated id a suffix so each item keeps its own row and source', () => {
    const rows = modelRows(
      [tool('t', 'done', { name: 'first' }), tool('t', 'awaiting-approval', { name: 'second' }), tool('t', 'done', { name: 'third' })],
      draws,
    )
    expect(rows.items.map((row) => row.id)).toEqual(['t', 't~2', 't~3'])
    expect([...rows.sources.values()].map((item) => item.kind === 'tool' && item.name)).toEqual(['first', 'second', 'third'])
    expect(promptTool(rows, 't')?.name).toBe('second')
    expect(promptTool(modelRows([tool('t', 'done', { name: 'first' }), tool('t', 'done', { name: 'second' })], draws), 't')?.name).toBe(
      'first',
    )
    expect(promptTool(rows, 'missing')).toBeUndefined()
  })

  it('nests a child of a repeated id under the nearest call before it', () => {
    const rows = modelRows(
      [
        tool('t', 'done'),
        { kind: 'message', id: 'a', role: 'assistant', text: 'one', parentId: 't' },
        tool('t', 'done'),
        { kind: 'message', id: 'b', role: 'assistant', text: 'two', parentId: 't' },
      ],
      draws,
    )
    expect(rows.parents.get('a')).toBe('t')
    expect(rows.parents.get('b')).toBe('t~2')
  })

  it('lists a deeper descendant under its top-level ancestor and treats an unknown or circular parent as none', () => {
    const rows = modelRows(
      [
        tool('task', 'running'),
        tool('inner', 'done', { parentId: 'task' }),
        { kind: 'message', id: 'deep', role: 'assistant', text: 'deep', parentId: 'inner' },
        { kind: 'message', id: 'orphan', role: 'assistant', text: 'orphan', parentId: 'gone' },
        tool('loop-a', 'done', { parentId: 'loop-b' }),
        tool('loop-b', 'done', { parentId: 'loop-a' }),
      ],
      draws,
    )
    const blocks = terminalBlocks(rows.items)
    expect(blocks.map((block) => block.key)).toEqual(['task:task', 'assistant_text:orphan', 'run:loop-a'])
    expect('task' in blocks[0]! && blocks[0].childIndices).toEqual([1, 2])
    expect(rows.parents.get('deep')).toBe('task')
    expect(rows.parents.get('orphan')).toBeNull()
  })

  it('nests a child under its parent tool', () => {
    const rows = modelRows(
      [tool('task', 'running'), { kind: 'message', id: 'child', role: 'assistant', text: 'sub', parentId: 'task' }],
      draws,
    )
    const blocks = terminalBlocks(rows.items)
    expect(blocks).toHaveLength(1)
    expect('task' in blocks[0]! && blocks[0].children.map((child) => child.key)).toEqual(['assistant_text:child'])
  })

  it('drops a custom item no renderer draws', () => {
    const rows = modelRows([{ kind: 'custom', id: 'x', type: 'chart', data: 1 }], () => false)
    expect(rows.items).toEqual([])
    expect(rows.sources.size).toBe(0)
  })

  it('resolves attachment urls by the ids the rows carry and sizes the image boxes', () => {
    const rows = modelRows(
      [
        { kind: 'message', id: 'u', role: 'user', text: '', attachments: [{ mediaType: 'image/png', url: 'blob:a' }] },
        tool('t', 'done', { output: { images: [{ url: 'blob:b', mediaType: 'image/png', bytes: 2048 }] } }),
      ],
      draws,
    )
    const user = rows.items[0]!
    expect(user.kind === 'user' && user.attachments).toEqual([
      { id: attachmentKey('u', 0), name: 'image/png', mediaType: 'image/png', bytes: 0 },
    ])
    expect(rows.attachmentUrls.get(attachmentKey('u', 0))).toBe('blob:a')
    const call = rows.items[1]!
    expect(call.kind === 'tool_call' && call.result?.images?.[0]?.bytes).toBe(2048)
  })

  it('keeps the row object of an item that is unchanged by value, and the whole list when nothing changed', () => {
    const build = (text: string): TranscriptItem[] => [
      { kind: 'message', id: 'u', role: 'user', text: 'hi' },
      tool('t', 'done', { output: { text: 'found' } }),
      { kind: 'message', id: 'a', role: 'assistant', text, streaming: true },
    ]
    const first = modelRows(build('hel'), draws)
    const second = modelRows(build('hello'), draws, first)
    expect(second.items[0]).toBe(first.items[0])
    expect(second.items[1]).toBe(first.items[1])
    expect(second.items[2]).not.toBe(first.items[2])
    expect(second.sources.get('t')).toBe(first.sources.get('t'))
    expect(modelRows(build('hello'), draws, second).items).toBe(second.items)
  })
})

describe('sameValue', () => {
  it('compares plain data by value', () => {
    expect(sameValue({ a: [1, { b: 'x' }] }, { a: [1, { b: 'x' }] })).toBe(true)
    expect(sameValue({ a: [1, { b: 'x' }] }, { a: [1, { b: 'y' }] })).toBe(false)
    expect(sameValue({ a: 1 }, { a: 1, b: undefined })).toBe(false)
    expect(sameValue([1], { 0: 1 })).toBe(false)
  })

  it('compares anything that is not a plain record or array by identity', () => {
    const date = new Date(1)
    expect(sameValue(new Date(1), new Date(2))).toBe(false)
    expect(sameValue(new Date(1), new Date(1))).toBe(false)
    expect(sameValue({ at: date }, { at: date })).toBe(true)
    expect(sameValue(new Map([[1, 2]]), new Map([[1, 3]]))).toBe(false)
  })

  it('gives up on a cycle instead of recursing forever', () => {
    const a: { self?: unknown } = {}
    a.self = a
    const b: { self?: unknown } = {}
    b.self = b
    expect(sameValue(a, b)).toBe(false)
  })
})

describe('toolNote', () => {
  it('names the states the row cannot show by colour alone', () => {
    expect(toolNote(tool('t', 'running'))).toBeUndefined()
    expect(toolNote(tool('t', 'pending'))).toBe('queued')
    expect(toolNote(tool('t', 'awaiting-approval'))).toBe('awaiting approval')
    expect(toolNote(tool('t', 'denied', { output: { text: 'x', truncated: true } }))).toBe('denied · output truncated')
    expect(toolNote(tool('t', 'done', { output: { text: 'x', truncated: true, totalChars: 48000 } }))).toBe(
      'output truncated, 48,000 chars in all',
    )
  })

  it('says how long an ended call took when both ends are known', () => {
    expect(toolNote(tool('t', 'done', { at: 1000, endedAt: 5200 }))).toBe('4.2s')
    expect(toolNote(tool('t', 'running', { at: 1000, endedAt: 5200 }))).toBeUndefined()
    expect(toolNote(tool('t', 'done', { endedAt: 5200 }))).toBeUndefined()
    expect(toolNote(tool('t', 'denied', { answeredBy: { author: { name: 'Ana' }, decision: 'deny' } }))).toBeUndefined()
  })
})

describe('workingLabel', () => {
  const activity = (item: ToolItem) => (item.name === 'search' ? 'Searching…' : undefined)

  it('draws nothing when idle or while the tail is streaming', () => {
    expect(workingLabel({ items: [] }, activity)).toBeUndefined()
    expect(workingLabel({ items: [], live: { state: 'idle' } }, activity)).toBeUndefined()
    const streaming: TranscriptItem = { kind: 'message', id: 'a', role: 'assistant', text: 'he', streaming: true }
    expect(workingLabel({ items: [streaming], live: { state: 'working' } }, activity)).toBeUndefined()
  })

  it('keeps the working row while the only thing streaming is reasoning the view hides', () => {
    const thinking: TranscriptItem = { kind: 'reasoning', id: 'r', text: 'hm', streaming: true }
    const transcript = { items: [thinking], live: { state: 'working' as const } }
    expect(workingLabel(transcript, activity)).toBeUndefined()
    expect(workingLabel(transcript, activity, true)).toBe('Working…')
  })

  it("prefers the host's activity, then the latest running tool's, then the default", () => {
    const items = [tool('t', 'running')]
    expect(workingLabel({ items, live: { state: 'working', activity: 'Planning…' } }, activity)).toBe('Planning…')
    expect(workingLabel({ items, live: { state: 'working' } }, activity)).toBe('Searching…')
    expect(workingLabel({ items: [tool('t', 'done')], live: { state: 'working' } }, activity)).toBe('Working…')
    expect(workingLabel({ items: [], live: { state: 'starting' } }, activity)).toBe('Starting…')
  })
})

describe('terminalBlocks alone', () => {
  it('keeps a named call out of a run', () => {
    const rows = modelRows([tool('a', 'done'), tool('b', 'done', { name: 'chart' }), tool('c', 'done'), tool('d', 'done')], draws)
    const blocks = terminalBlocks(rows.items, 0, undefined, (call) => call.name === 'chart')
    expect(blocks.map((block) => block.key)).toEqual(['run:a', 'tool_call:b', 'run:c'])
  })
})

describe('inputSummary', () => {
  it('reads an unknown input as key and value pairs', () => {
    expect(inputSummary({ segment: 'enterprise', limit: 20, tags: ['a'] })).toBe('segment: enterprise, limit: 20, tags: ["a"]')
    expect(inputSummary({})).toBe('')
    expect(inputSummary({ text: 'x'.repeat(200) })).toHaveLength(80)
  })

  it('leaves an input the built-in preview already reads, and anything that is not a record', () => {
    expect(inputSummary({ command: 'ls', timeout: 5 })).toBeUndefined()
    expect(inputSummary('plain')).toBeUndefined()
    expect(inputSummary([1, 2])).toBeUndefined()
    expect(inputSummary(null)).toBeUndefined()
  })

  it('survives a value JSON cannot write', () => {
    const cyclic: { self?: unknown } = {}
    cyclic.self = cyclic
    expect(inputSummary({ n: 1n })).toBe('n: "1n"')
    expect(inputSummary({ loop: cyclic })).toBe('loop: [unserializable]')
  })
})

describe('tool images', () => {
  const image = (url: string) => tool('t', 'done', { name: 'Shot', output: { images: [{ url }] } })

  it('keys an image on its address, so a replaced image is a new box', () => {
    expect(toolImages(image('blob:a'), false)?.[0]?.key).not.toBe(toolImages(image('blob:b'), false)?.[0]?.key)
    expect(toolImages(image('blob:a'), false)).toEqual([{ key: '0:blob:a', src: 'blob:a', name: 'shot-1' }])
  })

  it('names a remote image by its host and loads it only when the host opted in', () => {
    expect(toolImages(image('https://cdn.example.com/a.png?token=1'), false)).toEqual([
      { key: '0:https://cdn.example.com/a.png?token=1', name: 'shot-1', placeholder: 'cdn.example.com (remote image, not loaded)' },
    ])
    expect(toolImages(image('https://cdn.example.com/a.png'), true)?.[0]?.src).toBe('https://cdn.example.com/a.png')
  })

  it('never hands on an address that is not an image address', () => {
    expect(drawnImage('javascript:alert(1)', 'x', 'k', true)).toEqual({ key: 'k', name: 'x' })
    expect(drawnImage('data:text/html,<script>1</script>', 'x', 'k', true)).toEqual({ key: 'k', name: 'x' })
    expect(drawnImage('data:image/png;base64,AAAA', 'x', 'k', false).src).toBe('data:image/png;base64,AAAA')
  })

  it('draws none before the call ended', () => {
    expect(toolImages(tool('t', 'running', { output: { images: [{ url: 'blob:a' }] } }), false)).toBeUndefined()
  })
})
