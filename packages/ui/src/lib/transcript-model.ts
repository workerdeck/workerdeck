import type { MessageAuthor } from '@workerdeck/protocol'
import type { TranscriptItem as RowItem } from '@workerdeck/react'
import type { Author, ToolItem, Transcript, TranscriptItem } from '@workerdeck/transcript'
import type { HostImage } from '../components/terminal/host-render.tsx'
import { formatDuration, safeJson } from './format.ts'
import { REMOTE_IMAGE_NOTICE, remoteHost, safeImageUrl } from './url-policy.ts'

type ToolRowItem = Extract<RowItem, { kind: 'tool_call' }>

const MAX_COMPARE_DEPTH = 16
const SUMMARY_MAX_CHARS = 80

export type ModelRows = {
  items: RowItem[]
  // Keyed by the row's id, which is the item's own id unless an earlier item already had it.
  sources: ReadonlyMap<string, TranscriptItem>
  rowById: ReadonlyMap<string, RowItem>
  parents: ReadonlyMap<string, string | null>
  attachmentUrls: ReadonlyMap<string, string>
  // Every row id an item id was given, in order.
  rowIds: ReadonlyMap<string, readonly string[]>
}

export function attachmentKey(itemId: string, index: number): string {
  return `${itemId}:${index}`
}

function authorOf(author: Author): MessageAuthor {
  return { name: author.name, ...(author.id !== undefined && { login: author.id }) }
}

// An engine often repeats its output as the error; the row says it once.
function failureText(item: ToolItem): string {
  const output = item.output?.text?.trim() ? item.output.text : undefined
  const error = item.error?.trim() ? item.error : undefined
  if (output !== undefined && error !== undefined && output.trim() !== error.trim()) {
    return `${output}\n${error}`
  }
  return output ?? error ?? ''
}

function toolRow(item: ToolItem, id: string, parentToolUseId: string | null): ToolRowItem {
  const failed = item.status === 'error' || item.status === 'denied'
  const settled = failed || item.status === 'done'
  const text = failed ? failureText(item) : (item.output?.text ?? '')
  // The view draws the images itself, by URL; these refs only tell the height estimate how many boxes to expect.
  const images = item.output?.images?.map((image, partIndex) => ({
    partIndex,
    mediaType: image.mediaType ?? 'image/*',
    bytes: image.bytes ?? 0,
    sourceSeq: 0,
  }))
  return {
    kind: 'tool_call',
    id,
    name: item.name,
    input: item.input,
    parentToolUseId,
    ...(item.at !== undefined && { ts: item.at }),
    status: failed ? 'failed' : settled ? 'settled' : 'running',
    ...(settled && { result: { text, isError: failed, ...(images?.length && { images }) } }),
    ...(item.patch && { patch: item.patch }),
    ...(item.live !== undefined && { liveTail: item.live }),
    ...(item.answeredBy && { answeredBy: { author: authorOf(item.answeredBy.author), behavior: item.answeredBy.decision } }),
  }
}

function rowItem(item: TranscriptItem, id: string, parentToolUseId: string | null): RowItem {
  switch (item.kind) {
    case 'message': {
      if (item.role === 'assistant') {
        return { kind: 'assistant_text', id, text: item.text, streaming: item.streaming === true, parentToolUseId }
      }
      return {
        kind: 'user',
        id,
        text: item.text,
        ...(item.attachments?.length && {
          attachments: item.attachments.map((attachment, index) => ({
            id: attachmentKey(id, index),
            name: attachment.name ?? attachment.mediaType,
            mediaType: attachment.mediaType,
            bytes: attachment.bytes ?? 0,
          })),
        }),
        ...(item.author && { author: authorOf(item.author) }),
        ...(parentToolUseId !== null && { parentToolUseId }),
        ...(item.queued && { queued: true as const }),
      }
    }
    case 'reasoning': {
      return { kind: 'thinking', id, text: item.text, parentToolUseId }
    }
    case 'tool': {
      return toolRow(item, id, parentToolUseId)
    }
    case 'notice': {
      return { kind: 'notice', id, level: item.level === 'error' ? 'error' : 'info', text: item.text }
    }
    case 'turn-end': {
      return {
        kind: 'turn_result',
        id,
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
        id,
        parentToolUseId,
        ...(item.pending && { pending: true }),
        ...(item.tokensBefore !== undefined && { preTokens: item.tokensBefore }),
        ...(item.tokensAfter !== undefined && { postTokens: item.tokensAfter }),
      }
    }
    case 'file': {
      return {
        kind: 'file_delivered',
        id,
        path: item.name,
        bytes: item.bytes ?? 0,
        ...(item.description !== undefined && { description: item.description }),
      }
    }
    case 'custom': {
      // A placeholder the host renderer replaces whole; an assistant row because it can nest under a sub-agent.
      return { kind: 'assistant_text', id, text: '', streaming: false, parentToolUseId }
    }
  }
}

function isPlain(value: object): boolean {
  if (Array.isArray(value)) {
    return true
  }
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

// By value for plain records and arrays only: a Date, a Map or a class instance has state its keys do not show,
// so two of those are the same only when they are the same object.
export function sameValue(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) {
    return true
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || depth > MAX_COMPARE_DEPTH) {
    return false
  }
  if (!isPlain(a) || !isPlain(b)) {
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

type Placed = { item: TranscriptItem; id: string; index: number }

// Ids are the host's and a host can repeat one. The first keeps it; a later one gets `~2`, `~3`, so no row, key or
// lookup is shared by two items.
function placeItems(items: readonly TranscriptItem[], drawsCustom: (type: string) => boolean): Placed[] {
  const taken = new Set<string>()
  const placed: Placed[] = []
  items.forEach((item, index) => {
    if (item.kind === 'custom' && !drawsCustom(item.type)) {
      return
    }
    let id = item.id
    for (let copy = 2; taken.has(id); copy++) {
      id = `${item.id}~${copy}`
    }
    taken.add(id)
    placed.push({ item, id, index })
  })
  return placed
}

// A child names its parent by the parent's own id. With a repeated id that is the nearest call before the child,
// or the first one after it when the child came early.
function nearestTool(tools: readonly Placed[] | undefined, index: number): Placed | undefined {
  if (!tools) {
    return undefined
  }
  let before: Placed | undefined
  for (const tool of tools) {
    if (tool.index > index) {
      return before ?? tool
    }
    before = tool
  }
  return before
}

// The renderer nests one level: a child draws under a top-level call. A deeper descendant is listed under its
// top-level ancestor, and a parent that is no tool in this transcript is no parent.
function topLevelParents(placed: readonly Placed[]): Map<string, string | null> {
  const toolsById = new Map<string, Placed[]>()
  for (const entry of placed) {
    if (entry.item.kind === 'tool') {
      const list = toolsById.get(entry.item.id)
      if (list) {
        list.push(entry)
      } else {
        toolsById.set(entry.item.id, [entry])
      }
    }
  }
  const direct = new Map<string, Placed | undefined>()
  for (const entry of placed) {
    const parent = entry.item.parentId === undefined ? undefined : nearestTool(toolsById.get(entry.item.parentId), entry.index)
    direct.set(entry.id, parent === entry ? undefined : parent)
  }
  const parents = new Map<string, string | null>()
  for (const entry of placed) {
    let top = direct.get(entry.id)
    const seen = new Set<string>([entry.id])
    while (top !== undefined && !seen.has(top.id)) {
      seen.add(top.id)
      const above = direct.get(top.id)
      if (above === undefined) {
        break
      }
      top = above
    }
    parents.set(entry.id, top !== undefined && direct.get(top.id) === undefined ? top.id : null)
  }
  return parents
}

// A host hands over fresh objects on every render. A row is kept, object and all, while its item is unchanged by
// value, because the renderer re-draws a row only when its item is a different object.
export function modelRows(items: readonly TranscriptItem[], drawsCustom: (type: string) => boolean, previous?: ModelRows): ModelRows {
  const placed = placeItems(items, drawsCustom)
  const parents = topLevelParents(placed)
  const rows: RowItem[] = []
  const sources = new Map<string, TranscriptItem>()
  const rowById = new Map<string, RowItem>()
  const attachmentUrls = new Map<string, string>()
  const rowIds = new Map<string, string[]>()
  for (const { item, id } of placed) {
    const parent = parents.get(id) ?? null
    const before = previous?.sources.get(id)
    const kept =
      before !== undefined && previous?.parents.get(id) === parent && sameValue(before, item) ? previous.rowById.get(id) : undefined
    const row = kept ?? rowItem(item, id, parent)
    rows.push(row)
    sources.set(id, kept ? before! : item)
    rowById.set(id, row)
    const given = rowIds.get(item.id)
    if (given) {
      given.push(id)
    } else {
      rowIds.set(item.id, [id])
    }
    if (item.kind === 'message') {
      item.attachments?.forEach((attachment, index) => {
        if (attachment.url) {
          attachmentUrls.set(attachmentKey(id, index), attachment.url)
        }
      })
    }
  }
  const unchanged =
    previous !== undefined && previous.items.length === rows.length && rows.every((row, index) => row === previous.items[index])
  return { items: unchanged ? previous.items : rows, sources, rowById, parents, attachmentUrls, rowIds }
}

// The tool a prompt's `toolId` means. With a repeated id that is the call still waiting for an answer, else the first.
export function promptTool(model: ModelRows, toolId: string | undefined): ToolItem | undefined {
  const tools = (toolId === undefined ? [] : (model.rowIds.get(toolId) ?? []))
    .map((id) => model.sources.get(id))
    .filter((item): item is ToolItem => item?.kind === 'tool')
  return tools.filter((tool) => tool.status === 'awaiting-approval').at(-1) ?? tools[0]
}

// One image, decided once: an address that is not an image address is unavailable, and one that would be fetched
// over the network is named by its host and not loaded unless the host opted in.
export function drawnImage(url: string, name: string, key: string, allowRemote: boolean): HostImage {
  const src = safeImageUrl(url)
  if (src === undefined) {
    return { key, name }
  }
  const host = remoteHost(src)
  if (host !== undefined && !allowRemote) {
    return { key, name, placeholder: `${host} (${REMOTE_IMAGE_NOTICE})` }
  }
  return { key, src, name }
}

// Keyed by address, so swapping the image at one position is a new box and not the old one's cached picture.
export function toolImages(item: ToolItem, allowRemote: boolean): HostImage[] | undefined {
  const ended = item.status === 'done' || item.status === 'error' || item.status === 'denied'
  if (!ended || !item.output?.images?.length) {
    return undefined
  }
  return item.output.images.map((image, index) =>
    drawnImage(image.url, image.alt || `${item.name.toLowerCase()}-${index + 1}`, `${index}:${image.url}`, allowRemote),
  )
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
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : safeJson(value)}`)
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

// `undefined` means no working row: nothing runs, or the last item the reader can see is already streaming and is
// its own sign of life. Reasoning the view hides is not one.
export function workingLabel(
  transcript: Transcript,
  activityOf: (tool: ToolItem) => string | undefined,
  hideReasoning = false,
): string | undefined {
  const live = transcript.live
  if (!live || live.state === 'idle') {
    return undefined
  }
  const last = (hideReasoning ? transcript.items.filter((item) => item.kind !== 'reasoning') : transcript.items).at(-1)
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
