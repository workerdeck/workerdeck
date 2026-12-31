import { join } from 'node:path'
import { sumByName, type ContextRow } from '../../lib/context-breakdown.ts'

type Field = { number: number; value: number | Uint8Array }

const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const DEFAULT_STORE = 'antigravity-cli'
const LATEST_ROWS = 3
const MESSAGES_GROUP = 'Chat Messages'
const GROUP_NAMES: Record<string, string> = {
  [MESSAGES_GROUP]: 'Messages',
  'System Prompt': 'System prompt',
  'Mcp Tools': 'MCP tools',
  Unspecified: 'Other',
}
const utf8 = new TextDecoder('utf-8', { fatal: true })

function readVarint(bytes: Uint8Array, at: number): [value: number, next: number] {
  let value = 0
  let scale = 1
  for (let index = at; index < bytes.length; index++) {
    const byte = bytes[index]!
    value += (byte & 127) * scale
    if (byte < 128) {
      return [value, index + 1]
    }
    scale *= 128
  }
  throw new Error('truncated varint')
}

function fields(bytes: Uint8Array): Field[] {
  const out: Field[] = []
  let at = 0
  while (at < bytes.length) {
    const [key, next] = readVarint(bytes, at)
    const number = Math.floor(key / 8)
    at = next
    switch (key % 8) {
      case 0: {
        const [value, after] = readVarint(bytes, at)
        out.push({ number, value })
        at = after
        break
      }
      case 1: {
        at += 8
        break
      }
      case 2: {
        const [length, start] = readVarint(bytes, at)
        at = start + length
        if (at > bytes.length) {
          throw new Error('truncated field')
        }
        out.push({ number, value: bytes.subarray(start, at) })
        break
      }
      case 5: {
        at += 4
        break
      }
      default: {
        throw new Error('unknown wire type')
      }
    }
  }
  return out
}

function messages(bytes: Uint8Array | undefined, number: number): Uint8Array[] {
  return bytes ? fields(bytes).flatMap((field) => (field.number === number && typeof field.value !== 'number' ? [field.value] : [])) : []
}

function integer(bytes: Uint8Array, number: number): number {
  const value = fields(bytes).find((field) => field.number === number)?.value
  return typeof value === 'number' ? value : 0
}

function named(bytes: Uint8Array, tokensField: number): { name: string; tokens: number } {
  return { name: utf8.decode(messages(bytes, 1)[0]), tokens: integer(bytes, tokensField) }
}

function itemName(group: string, name: string): string {
  if (group !== MESSAGES_GROUP) {
    return name
  }
  const step = name
    .replace(/^\d+:\s*/, '')
    .replaceAll('_', ' ')
    .toLowerCase()
  return step.charAt(0).toUpperCase() + step.slice(1)
}

// agy's schema is private: metadata 1 > 9 > 10 holds the estimated total (1) and the breakdown (3), whose groups (1)
// carry a name (1), tokens (4) and children (5: name 1, tokens 3). A sum that misses the total means the layout moved.
export function decodeContextBreakdown(blob: Uint8Array): ContextRow[] | undefined {
  try {
    const usage = messages(messages(messages(blob, 1)[0], 9)[0], 10)[0]
    if (!usage) {
      return undefined
    }
    const rows = messages(messages(usage, 3)[0], 1).map((group) => {
      const { name, tokens } = named(group, 4)
      const items = messages(group, 5).map((child) => {
        const item = named(child, 3)
        return { ...item, name: itemName(name, item.name) }
      })
      return { name: GROUP_NAMES[name] ?? name, tokens, items: sumByName(items) }
    })
    const total = rows.reduce((sum, row) => sum + row.tokens, 0)
    return total > 0 && total === integer(usage, 1) ? rows : undefined
  } catch {
    return undefined
  }
}

export function geminiConversationFile(home: string, store: string | undefined, sessionId: string): string | undefined {
  return SESSION_ID.test(sessionId) ? join(home, '.gemini', store ?? DEFAULT_STORE, 'conversations', `${sessionId}.db`) : undefined
}

// The one file under `~/.gemini` WorkerDeck reads, always read-only: the session's own conversation, never a credential.
export async function readGeminiContext(file: string): Promise<ContextRow[] | undefined> {
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      const rows = db.prepare('select data from gen_metadata order by idx desc limit ?').all(LATEST_ROWS)
      for (const { data } of rows) {
        const breakdown = data instanceof Uint8Array ? decodeContextBreakdown(data) : undefined
        if (breakdown) {
          return breakdown
        }
      }
      return undefined
    } finally {
      db.close()
    }
  } catch {
    return undefined
  }
}
