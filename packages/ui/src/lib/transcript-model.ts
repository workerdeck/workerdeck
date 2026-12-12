import type { MessageAuthor } from '@workerdeck/protocol'
import type { TranscriptItem as RowItem } from '@workerdeck/react'
import type { Author, ToolItem, Transcript, TranscriptItem } from '@workerdeck/transcript'
import { formatDuration } from './format.ts'

type ToolRowItem = Extract<RowItem, { kind: 'tool_call' }>

const MAX_COMPARE_DEPTH = 16
const SUMMARY_MAX_CHARS = 80

export type ModelRows = {
  items: RowItem[]
  sources: ReadonlyMap<string, TranscriptItem>
  rowById: ReadonlyMap<string, RowItem>
  attachmentUrls: ReadonlyMap<string, string>
  imageUrls: ReadonlyMap<string, string>
}

export function attachmentKey(itemId: string, index: number): string {
  return `${itemId}:${index}`
}

export function imageKey(toolId: string, index: number): string {
  return `${toolId}:${index}`
}

function authorOf(author: Author): MessageAuthor {
  return { name: author.name, ...(author.id !== undefined && { login: author.id }) }
}

function toolRow(item: ToolItem): ToolRowItem {
  const failed = item.status === 'error' || item.status === 'denied'
  const settled = failed || item.status === 'done'
  const text = failed ? [item.output?.text, item.error].filter(Boolean).join('\n') : (item.output?.text ?? '')
  const images = item.output?.images?.map((image, partIndex) => ({
    partIndex,
    mediaType: image.mediaType ?? 'image/*',
    bytes: image.bytes ?? 0,
    sourceSeq: 0,
  }))
  return {
    kind: 'tool_call',
    id: item.id,
    name: item.name,
    input: item.input,
    parentToolUseId: item.parentId ?? null,
    ...(item.at !== undefined && { ts: item.at }),
    status: failed ? 'failed' : settled ? 'settled' : 'running',
    ...(settled && { result: { text, isError: failed, ...(images?.length && { images }) } }),
    ...(item.patch && { patch: item.patch }),
    ...(item.live !== undefined && { liveTail: item.live }),
    ...(item.answeredBy && { answeredBy: { author: authorOf(item.answeredBy.author), behavior: item.answeredBy.decision } }),
  }
}

function rowItem(item: TranscriptItem): RowItem {
  const parentToolUseId = item.parentId ?? null
  switch (item.kind) {
    case 'message': {
      if (item.role === 'assistant') {
        return { kind: 'assistant_text', id: item.id, text: item.text, streaming: item.streaming === true, parentToolUseId }
      }
      return {
        kind: 'user',
        id: item.id,
        text: item.text,
        ...(item.attachments?.length && {
          attachments: item.attachments.map((attachment, index) => ({
            id: attachmentKey(item.id, index),
            name: attachment.name ?? attachment.mediaType,
            mediaType: attachment.mediaType,
            bytes: attachment.bytes ?? 0,
          })),
        }),
        ...(item.author && { author: authorOf(item.author) }),
        ...(item.parentId !== undefined && { parentToolUseId: item.parentId }),
        ...(item.queued && { queued: true as const }),
      }
    }
    case 'reasoning': {
      return { kind: 'thinking', id: item.id, text: item.text, parentToolUseId }
    }
    case 'tool': {
      return toolRow(item)
    }
    case 'notice': {
      return { kind: 'notice', id: item.id, level: item.level === 'error' ? 'error' : 'info', text: item.text }
    }
    case 'turn-end': {
      return {
        kind: 'turn_result',
        id: item.id,
        subtype: item.error === undefined ? 'success' : 'error',
        isError: item.error !== undefined,
        durationMs: item.durationMs ?? 0,
        totalCostUsd: item.costUsd ?? 0,
        ...(item.error !== undefined && { errors: [item.error] }),
      }
    }
    case 'compaction': {
      return {
        kind: 'compaction',
        id: item.id,
        parentToolUseId,
        ...(item.pending && { pending: true }),
        ...(item.tokensBefore !== undefined && { preTokens: item.tokensBefore }),
        ...(item.tokensAfter !== undefined && { postTokens: item.tokensAfter }),
      }
    }
    case 'file': {
      return {
        kind: 'file_delivered',
        id: item.id,
        path: item.name,
        bytes: item.bytes ?? 0,
        ...(item.description !== undefined && { description: item.description }),
      }
    }
    case 'custom': {
      // A placeholder the host renderer replaces whole; an assistant row because it can nest under a sub-agent.
      return { kind: 'assistant_text', id: item.id, text: '', streaming: false, parentToolUseId }
    }
  }
}

export function sameValue(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) {
    return true
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || depth > MAX_COMPARE_DEPTH) {
    return false
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, index) => sameValue(value, b[index], depth + 1))
  }
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) => Object.hasOwn(b, key) && sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], depth + 1),
    )
  )
}

// A host hands over fresh objects on every render. A row is kept, object and all, while its item is unchanged by
// value, because the renderer re-draws a row only when its item is a different object.
export function modelRows(items: readonly TranscriptItem[], drawsCustom: (type: string) => boolean, previous?: ModelRows): ModelRows {
  const rows: RowItem[] = []
  const sources = new Map<string, TranscriptItem>()
  const rowById = new Map<string, RowItem>()
  const attachmentUrls = new Map<string, string>()
  const imageUrls = new Map<string, string>()
  for (const item of items) {
    if (item.kind === 'custom' && !drawsCustom(item.type)) {
      continue
    }
    const before = previous?.sources.get(item.id)
    const kept = before !== undefined && sameValue(before, item) ? previous?.rowById.get(item.id) : undefined
    const row = kept ?? rowItem(item)
    rows.push(row)
    sources.set(item.id, kept ? before! : item)
    rowById.set(item.id, row)
    if (item.kind === 'message') {
      item.attachments?.forEach((attachment, index) => {
        if (attachment.url) {
          attachmentUrls.set(attachmentKey(item.id, index), attachment.url)
        }
      })
    }
    if (item.kind === 'tool') {
      item.output?.images?.forEach((image, index) => imageUrls.set(imageKey(item.id, index), image.url))
    }
  }
  const unchanged =
    previous !== undefined && previous.items.length === rows.length && rows.every((row, index) => row === previous.items[index])
  return { items: unchanged ? previous.items : rows, sources, rowById, attachmentUrls, imageUrls }
}

// The one-line input summary of a tool the renderer has no better reading for: `key: value` pairs instead of raw JSON.
// `undefined` where the built-in preview already picks the argument that matters.
export function inputSummary(input: unknown, max = SUMMARY_MAX_CHARS): string | undefined {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return undefined
  }
  const record = input as Record<string, unknown>
  const primary = record.command ?? record.file_path ?? record.path ?? record.url ?? record.pattern ?? record.query ?? record.description
  if (typeof primary === 'string') {
    return undefined
  }
  const text = Object.entries(record)
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : (JSON.stringify(value) ?? '')}`)
    .join(', ')
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}

function truncatedNote(item: ToolItem): string | undefined {
  if (!item.output?.truncated) {
    return undefined
  }
  const total = item.output.totalChars
  return total === undefined ? 'output truncated' : `output truncated, ${total.toLocaleString('en-US')} chars in all`
}

function tookNote(item: ToolItem): string | undefined {
  const ended = item.status === 'done' || item.status === 'error' || item.status === 'denied'
  return ended && item.at !== undefined && item.endedAt !== undefined && item.endedAt >= item.at
    ? formatDuration(item.endedAt - item.at)
    : undefined
}

export function toolNote(item: ToolItem): string | undefined {
  const notes = [
    tookNote(item),
    item.status === 'awaiting-approval' ? 'awaiting approval' : undefined,
    item.status === 'pending' ? 'queued' : undefined,
    item.status === 'denied' && !item.answeredBy ? 'denied' : undefined,
    truncatedNote(item),
  ].filter(Boolean)
  return notes.length > 0 ? notes.join(' · ') : undefined
}

function toolBusy(item: ToolItem): boolean {
  return item.status === 'pending' || item.status === 'running'
}

// `undefined` means no working row: nothing runs, or the tail is already streaming and is its own sign of life.
export function workingLabel(transcript: Transcript, activityOf: (tool: ToolItem) => string | undefined): string | undefined {
  const live = transcript.live
  if (!live || live.state === 'idle') {
    return undefined
  }
  const last = transcript.items.at(-1)
  if (last && (last.kind === 'reasoning' || (last.kind === 'message' && last.role === 'assistant')) && last.streaming) {
    return undefined
  }
  if (live.activity) {
    return live.activity
  }
  for (let index = transcript.items.length - 1; index >= 0; index--) {
    const item = transcript.items[index]!
    if (item.kind === 'tool' && toolBusy(item)) {
      const activity = activityOf(item)
      if (activity) {
        return activity
      }
      break
    }
  }
  return live.state === 'starting' ? 'Starting…' : 'Working…'
}
