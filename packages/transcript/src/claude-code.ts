import { occurrenceIds, recordId, toolId } from './ids.ts'
import type { Attachment, FilePatch, ImageRef, MessageItem, PatchHunk, ToolItem, ToolOutput, Transcript, TranscriptItem } from './model.ts'

type Fields = Record<string, unknown>
type SessionRecord = {
  id: string
  record: Fields
  blocks: Fields[]
  at?: number
}

type Completion = Pick<ToolItem, 'output' | 'status' | 'error' | 'patch' | 'endedAt'>

export function fromClaudeCode(lines: string | readonly unknown[]): Transcript {
  const items: TranscriptItem[] = []
  if (typeof lines !== 'string' && !Array.isArray(lines)) {
    return { items }
  }
  const nextId = occurrenceIds()
  const nextResult = occurrenceIds()
  const records: SessionRecord[] = []
  const results = new Map<string, Completion>()
  const agentCalls = new Set<string>()
  const resultAgents = new Map<string, string>()
  const parents = new Map<string, string | undefined>()

  let lineIndex = 0
  for (const line of sessionLines(lines)) {
    const fallbackId = `~l:${lineIndex++}`
    const record = parseRecord(line)
    if (!record || (record.type !== 'user' && record.type !== 'assistant' && record.type !== 'system')) {
      continue
    }
    const id = typeof record.uuid === 'string' ? nextId(recordId('c', record.uuid)) : fallbackId
    const at = timestamp(record.timestamp)
    const blocks =
      record.type === 'system'
        ? []
        : content(fields(record.message)?.content).map((block) =>
            block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string'
              ? { ...block, id: nextId(toolId(block.id)) }
              : block,
          )
    records.push({ id, record, at, blocks })
    const result = fields(record.toolUseResult)
    for (const block of blocks) {
      if (block.type === 'tool_use' && typeof block.id === 'string' && (block.name === 'Task' || block.name === 'Agent')) {
        if (typeof record.uuid === 'string') {
          parents.set(record.uuid, parents.has(record.uuid) ? undefined : block.id)
        }
        agentCalls.add(block.id)
      }
      if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
        if (block.is_error !== undefined && typeof block.is_error !== 'boolean') {
          continue
        }
        const resultId = nextResult(toolId(block.tool_use_id))
        const output = toolOutput(block.content)
        const failed = block.is_error === true
        results.set(resultId, {
          status: failed ? 'error' : 'done',
          output: failed ? { images: output.images } : output,
          error: failed ? output.text : undefined,
          patch: filePatch(result),
          endedAt: at,
        })
        if (typeof result?.agentId === 'string') {
          resultAgents.set(resultId, result.agentId)
        }
      }
    }
  }

  const agents = new Map<string, string>()
  for (const call of agentCalls) {
    const agent = resultAgents.get(call)
    if (agent && !agents.has(agent)) {
      agents.set(agent, call)
    }
  }

  for (const { id, record, at, blocks } of records) {
    const agentId = string(record.agentId)
    const parentUuid = string(record.parentUuid)
    const explicit = string(record.parent_tool_use_id) ?? string(record.parentToolUseID) ?? string(record.parentToolUseId)
    let parentId = explicit === undefined ? undefined : toolId(explicit)
    if (record.isSidechain === true && parentId === undefined) {
      parentId = agentId ? agents.get(agentId) : undefined
      if (!parentId && parentUuid) {
        parentId = parents.get(parentUuid) ?? (agentCalls.has(toolId(parentUuid)) ? toolId(parentUuid) : undefined)
      }
    }
    if (parentId && typeof record.uuid === 'string' && !parents.has(record.uuid)) {
      parents.set(record.uuid, parentId)
    }
    if (agentId && parentId && record.isSidechain === true && !agents.has(agentId)) {
      agents.set(agentId, parentId)
    }
    const base = { at, parentId }
    if (record.type === 'system') {
      if (record.subtype === 'compact_boundary') {
        const meta = fields(record.compactMetadata)
        items.push({ ...base, id, kind: 'compaction', tokensBefore: finite(meta?.preTokens), tokensAfter: finite(meta?.postTokens) })
      } else if (record.subtype === 'turn_duration') {
        items.push({ ...base, id, kind: 'turn-end', durationMs: finite(record.durationMs) })
      }
      continue
    }
    const role = record.type === 'user' ? 'user' : 'assistant'
    const attachments: Attachment[] = []
    let firstMessage: MessageItem | undefined
    for (const [index, block] of blocks.entries()) {
      const partId = `${id}:${index}`
      if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        items.push({
          ...base,
          id: block.id,
          kind: 'tool',
          name: block.name,
          input: block.input,
          status: 'running',
          ...results.get(block.id),
        })
      } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
        items.push({ ...base, id: partId, kind: 'reasoning', text: block.thinking })
      } else if (block.type === 'text' && typeof block.text === 'string' && record.isMeta !== true) {
        const message: MessageItem = { ...base, id: partId, kind: 'message', role, text: block.text }
        firstMessage ??= message
        items.push(message)
      } else if (block.type === 'image') {
        const ref = image(block)
        if (ref) {
          attachments.push({ ...ref, mediaType: ref.mediaType ?? 'image/*' })
        }
      }
    }
    if (attachments.length) {
      if (firstMessage) {
        firstMessage.attachments = attachments
      } else {
        items.push({
          ...base,
          id: `${id}:images`,
          kind: 'message',
          role,
          text: '',
          attachments,
        })
      }
    }
  }
  return { items }
}

function* sessionLines(input: string | readonly unknown[]): Generator<unknown> {
  const seen = new Set<string>()
  for (const entry of typeof input === 'string' ? [input] : input) {
    if (typeof entry === 'string') {
      if (seen.has(entry)) {
        continue
      }
      seen.add(entry)
    }
    if (typeof entry === 'string' && entry.includes('\n')) {
      yield* entry.split('\n')
    } else {
      yield entry
    }
  }
}

function parseRecord(line: unknown): Fields | undefined {
  if (typeof line !== 'string') {
    return fields(line)
  }
  try {
    return fields(JSON.parse(line))
  } catch {
    return undefined
  }
}

function fields(value: unknown): Fields | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : undefined
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function timestamp(value: unknown): number | undefined {
  return finite(typeof value === 'string' ? Date.parse(value) : value)
}

function content(value: unknown): Fields[] {
  if (typeof value === 'string') {
    return [{ type: 'text', text: value }]
  }
  return Array.isArray(value) ? value.filter((block): block is Fields => !!fields(block)) : []
}

function image(block: Fields): ImageRef | undefined {
  const source = fields(block.source)
  const mediaType = string(source?.media_type)
  if (source?.type === 'base64' && typeof source.data === 'string' && mediaType?.startsWith('image/')) {
    return { url: `data:${mediaType};base64,${source.data}`, mediaType }
  }
  if (source?.type === 'url' && typeof source.url === 'string') {
    return { url: source.url, mediaType }
  }
  return undefined
}

function toolOutput(value: unknown): ToolOutput {
  const text: string[] = []
  const images: ImageRef[] = []
  for (const block of content(value)) {
    if (block.type === 'text' && typeof block.text === 'string') {
      text.push(block.text)
    } else if (block.type === 'image') {
      const ref = image(block)
      if (ref) {
        images.push(ref)
      }
    }
  }
  return { text: text.length ? text.join('\n') : undefined, images: images.length ? images : undefined }
}

function filePatch(result?: Fields): FilePatch | undefined {
  if (!Array.isArray(result?.structuredPatch)) {
    return undefined
  }
  const hunks = result.structuredPatch.filter(isHunk)
  if (!hunks.length) {
    return undefined
  }
  const kind = result.type === 'create' || result.originalFile === null ? 'create' : 'update'
  return { path: string(result.filePath), kind, hunks }
}

function isHunk(value: unknown): value is PatchHunk {
  const hunk = fields(value)
  return (
    !!hunk &&
    [hunk.oldStart, hunk.oldLines, hunk.newStart, hunk.newLines].every(Number.isFinite) &&
    Array.isArray(hunk.lines) &&
    hunk.lines.every((line) => typeof line === 'string')
  )
}
