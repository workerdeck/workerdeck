import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { categoriesAt, contextBaseline } from '../src/engines/claude/context-usage.ts'
import { CodexContextRollout } from '../src/engines/codex/context-rollout.ts'
import { decodeContextBreakdown, geminiConversationFile, readGeminiContext } from '../src/engines/gemini/context-store.ts'
import { contextItems, scaledCategories } from '../src/lib/context-breakdown.ts'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wd-context-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function varint(value: number): number[] {
  return value < 128 ? [value] : [(value % 128) + 128, ...varint(Math.floor(value / 128))]
}
function int(field: number, value: number): number[] {
  return [...varint(field * 8), ...varint(value)]
}
function bytes(field: number, value: number[] | string): number[] {
  const body = typeof value === 'string' ? [...Buffer.from(value)] : value
  return [...varint(field * 8 + 2), ...varint(body.length), ...body]
}
function agyBlob(total: number): Uint8Array {
  const group = (name: string, tokens: number, items: Array<[string, number]>) =>
    bytes(1, [...bytes(1, name), ...int(4, tokens), ...items.flatMap(([item, count]) => bytes(5, [...bytes(1, item), ...int(3, count)]))])
  const groups = [
    ...group('System Prompt', 3000, [['identity', 3000]]),
    ...group('Chat Messages', 1000, [
      ['0: USER_INPUT', 300],
      ['1: PLANNER_RESPONSE', 200],
      ['2: USER_INPUT', 500],
    ]),
  ]
  return Uint8Array.from(bytes(1, bytes(9, bytes(10, [...int(1, total), ...bytes(3, groups)]))))
}

function line(type: string, payload: unknown): string {
  return `${JSON.stringify({ timestamp: 't', type, payload })}\n`
}
function message(role: string, text: string): object {
  return { type: 'message', role, content: [{ type: 'input_text', text }] }
}
function totals(rows: Array<{ name: string; tokens: number }> | undefined): Record<string, number> {
  return Object.fromEntries((rows ?? []).map((row) => [row.name, row.tokens]))
}

describe('scaledCategories', () => {
  it('scales the rows to the measured total and adds the free space', () => {
    const rows = [
      { name: 'Tools', tokens: 300, items: [{ name: 'exec', tokens: 300 }] },
      { name: 'Messages', tokens: 100 },
    ]
    expect(scaledCategories(rows, 200, 1000)).toEqual([
      { name: 'Tools', tokens: 150, color: 'inactive', kind: 'used', items: [{ name: 'exec', tokens: 150 }] },
      { name: 'Messages', tokens: 50, color: 'inactive', kind: 'used' },
      { name: 'Free space', tokens: 800, color: 'inactive', kind: 'free' },
    ])
    expect(scaledCategories(undefined, 200, 1000)).toEqual([])
  })

  it('folds the smallest items into one', () => {
    const items = contextItems(Array.from({ length: 20 }, (_, i) => ({ name: `s${i + 1}`, tokens: i + 1 })))
    expect(items).toHaveLength(15)
    expect(items[0]).toEqual({ name: 's20', tokens: 20 })
    expect(items.at(-1)).toEqual({ name: '6 more', tokens: 21 })
  })
})

describe('Claude context detail', () => {
  const raw = {
    totalTokens: 1100,
    categories: [
      { name: 'MCP tools (deferred)', tokens: 90, color: 'x', kind: 'deferred' as const },
      { name: 'Messages', tokens: 1000, color: 'x', kind: 'used' as const },
      { name: 'Free space', tokens: 5000, color: 'x', kind: 'free' as const },
    ],
    mcpTools: [
      { name: 'a', serverName: 'box', tokens: 40, isLoaded: false },
      { name: 'b', serverName: 'box', tokens: 50, isLoaded: false },
      { name: 'c', serverName: 'box', tokens: 7, isLoaded: true },
    ],
    messageBreakdown: {
      toolCallTokens: 100,
      toolResultTokens: 500,
      attachmentTokens: 26_000,
      assistantMessageTokens: 200,
      userMessageTokens: 100,
      redirectedContextTokens: 0,
      unattributedTokens: 0,
      toolCallsByType: [{ name: 'Bash', callTokens: 100, resultTokens: 500 }],
      attachmentsByType: [],
    },
  }

  it('lists what each row holds and never counts attachments past the row', () => {
    const [deferred, messages] = categoriesAt(contextBaseline(raw), 1100)
    expect(deferred).toMatchObject({ kind: 'deferred', items: [{ name: 'box', tokens: 90 }] })
    expect(messages!.items).toEqual([
      { name: 'Tool: Bash', tokens: 600 },
      { name: 'Agent replies', tokens: 200 },
      { name: 'User messages', tokens: 100 },
      { name: 'Attachments', tokens: 100 },
    ])
  })

  it('names the growth since the last reading', () => {
    const [, messages, free] = categoriesAt(contextBaseline(raw), 1400)
    expect(messages!.tokens).toBe(1300)
    expect(messages!.items!.at(-1)).toEqual({ name: 'Since the last full reading', tokens: 300 })
    expect(free!.tokens).toBe(4700)
  })
})

describe('CodexContextRollout', () => {
  it('sorts the items by row, reads on from where it stopped, and starts again at a compaction', async () => {
    const path = join(dir, 'rollout.jsonl')
    const base = 'b'.repeat(400)
    writeFileSync(
      path,
      line('session_meta', { base_instructions: { text: base } }) +
        line('response_item', message('developer', base)) +
        line('response_item', message('developer', `<skills_instructions>${'s'.repeat(179)}`)) +
        line('response_item', message('user', `# AGENTS.md instructions${'a'.repeat(176)}`)) +
        line('response_item', message('user', 'u'.repeat(40))) +
        line('response_item', { type: 'custom_tool_call', call_id: 'c1', name: 'exec', input: 'i'.repeat(80) }),
    )
    const rollout = CodexContextRollout.at(path)!
    expect(totals(await rollout.read())).toEqual({ 'System prompt': 100, Skills: 50, 'Memory files': 50, Messages: 30 })

    const output = line('response_item', { type: 'custom_tool_call_output', call_id: 'c1', output: 'é'.repeat(200) })
    appendFileSync(path, output.slice(0, 120))
    expect(totals(await rollout.read())['Tool results']).toBeUndefined()
    appendFileSync(path, output.slice(120))
    expect((await rollout.read())!.find((row) => row.name === 'Tool results')).toEqual({
      name: 'Tool results',
      tokens: 100,
      items: [{ name: 'exec', tokens: 100 }],
    })

    appendFileSync(path, line('compacted', { replacement_history: [message('user', 'u'.repeat(40))] }))
    expect(totals(await rollout.read())).toEqual({ 'System prompt': 100, Messages: 10 })
  })

  it('answers nothing for a missing file or a path it does not know', async () => {
    expect(await CodexContextRollout.at(join(dir, 'gone.jsonl'))!.read()).toBeUndefined()
    expect(CodexContextRollout.at('relative.jsonl')).toBeUndefined()
    expect(CodexContextRollout.at(null)).toBeUndefined()
  })
})

describe('Gemini context store', () => {
  const id = '7b934bd8-4f75-436a-83aa-8049357e80ba'

  it('reads the breakdown from the newest record that has one', async () => {
    const path = join(dir, `${id}.db`)
    const db = new DatabaseSync(path)
    db.exec('create table gen_metadata (idx integer primary key, data blob)')
    const insert = db.prepare('insert into gen_metadata values (?, ?)')
    insert.run(0, agyBlob(4000))
    insert.run(1, Uint8Array.from(int(1, 5)))
    db.close()
    expect(await readGeminiContext(path)).toEqual([
      { name: 'System prompt', tokens: 3000, items: [{ name: 'identity', tokens: 3000 }] },
      {
        name: 'Messages',
        tokens: 1000,
        items: [
          { name: 'User input', tokens: 800 },
          { name: 'Planner response', tokens: 200 },
        ],
      },
    ])
  })

  it('hides a breakdown that does not add up or cannot be read', async () => {
    expect(decodeContextBreakdown(agyBlob(4001))).toBeUndefined()
    expect(decodeContextBreakdown(Uint8Array.from([255, 255]))).toBeUndefined()
    expect(await readGeminiContext(join(dir, 'gone.db'))).toBeUndefined()
  })

  it('only names the conversation file of a real session id', () => {
    expect(geminiConversationFile('/h', undefined, id)).toBe(`/h/.gemini/antigravity-cli/conversations/${id}.db`)
    expect(geminiConversationFile('/h', undefined, '../../oauth_creds')).toBeUndefined()
  })
})
