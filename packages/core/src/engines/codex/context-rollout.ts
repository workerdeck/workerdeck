import { open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { ContextUsageItem } from '@workerdeck/protocol'
import type { ContextRow } from '../../lib/context-breakdown.ts'

type ContentPart = { type?: string; text?: string }
type NamedTool = { name?: string; tools?: NamedTool[] }
type ResponseItem = {
  type?: string
  role?: string
  content?: ContentPart[] | null
  tools?: NamedTool[]
  name?: string
  call_id?: string
  arguments?: unknown
  input?: unknown
  action?: unknown
  output?: unknown
  encrypted_content?: string | null
}
type RolloutLine = {
  type?: string
  payload?: ResponseItem & {
    base_instructions?: { text?: string } | string | null
    dynamic_tools?: NamedTool[] | null
    replacement_history?: ResponseItem[] | null
  }
}

const CHUNK_BYTES = 1024 * 1024
const BYTES_PER_TOKEN = 4
// Codex's own estimate for an image, whatever its size on disk.
const IMAGE_TOKENS = 1844
const REASONING_OVERHEAD_BYTES = 650
const WANTED_LINE = /"type":\s*"(?:response_item|compacted|session_meta)"/
const LINE_HEAD_BYTES = 300

const SYSTEM_PROMPT = 'System prompt'
const BASE_INSTRUCTIONS = 'base instructions'
const TOOLS = 'Tools'
const SKILLS = 'Skills'
const MEMORY_FILES = 'Memory files'
const MESSAGES = 'Messages'
const TOOL_RESULTS = 'Tool results'
const ROW_ORDER = [SYSTEM_PROMPT, TOOLS, SKILLS, MEMORY_FILES, MESSAGES, TOOL_RESULTS]

function textTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text) / BYTES_PER_TOKEN)
}

function valueTokens(value: unknown): number {
  if (value === undefined || value === null) {
    return 0
  }
  if (Array.isArray(value)) {
    return value.reduce((sum: number, part: unknown) => sum + partTokens(part), 0)
  }
  return textTokens(typeof value === 'string' ? value : JSON.stringify(value))
}

function partTokens(part: unknown): number {
  const { type, text } = (part ?? {}) as ContentPart
  if (type === 'input_image') {
    return IMAGE_TOKENS
  }
  return typeof text === 'string' ? textTokens(text) : valueTokens(JSON.stringify(part))
}

function reasoningTokens(item: ResponseItem): number {
  const decoded = ((item.encrypted_content?.length ?? 0) * 3) / 4 - REASONING_OVERHEAD_BYTES
  return Math.max(0, Math.ceil(decoded / BYTES_PER_TOKEN))
}

function instructionSection(text: string): string {
  return /^\s*<([a-z_ ]+)>/.exec(text)?.[1]?.replaceAll('_', ' ') ?? 'developer instructions'
}

export class CodexContextRollout {
  readonly path: string
  #offset = 0
  #partial: Buffer[] = []
  #rows = new Map<string, Map<string, number>>()
  #toolNames = new Map<string, string>()
  #meta: RolloutLine['payload']
  #sawBaseInstructions = false
  #sawTools = false
  #reading: Promise<ContextRow[] | undefined> = Promise.resolve(undefined)

  constructor(path: string) {
    this.path = path
  }

  static at(path: unknown): CodexContextRollout | undefined {
    return typeof path === 'string' && isAbsolute(path) && path.endsWith('.jsonl') ? new CodexContextRollout(path) : undefined
  }

  read(): Promise<ContextRow[] | undefined> {
    this.#reading = this.#reading.then(() => this.#readNew())
    return this.#reading
  }

  async #readNew(): Promise<ContextRow[] | undefined> {
    let file: Awaited<ReturnType<typeof open>> | undefined
    try {
      file = await open(this.path, 'r')
      const buffer = Buffer.allocUnsafe(CHUNK_BYTES)
      for (;;) {
        const { bytesRead } = await file.read(buffer, 0, CHUNK_BYTES, this.#offset)
        if (bytesRead === 0) {
          break
        }
        this.#offset += bytesRead
        this.#take(buffer.subarray(0, bytesRead))
      }
      return this.#result()
    } catch {
      return undefined
    } finally {
      await file?.close().catch(() => undefined)
    }
  }

  #take(chunk: Buffer): void {
    let start = 0
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      const line = Buffer.concat([...this.#partial, chunk.subarray(start, end)])
      this.#partial = []
      this.#foldLine(line)
      start = end + 1
    }
    if (start < chunk.length) {
      this.#partial.push(Buffer.from(chunk.subarray(start)))
    }
  }

  #foldLine(line: Buffer): void {
    if (!WANTED_LINE.test(line.toString('utf8', 0, LINE_HEAD_BYTES))) {
      return
    }
    let entry: RolloutLine
    try {
      entry = JSON.parse(line.toString('utf8')) as RolloutLine
    } catch {
      return
    }
    const payload = entry.payload
    if (!payload) {
      return
    }
    if (entry.type === 'session_meta') {
      this.#meta ??= { base_instructions: payload.base_instructions, dynamic_tools: payload.dynamic_tools }
    } else if (entry.type === 'compacted') {
      this.#rows.clear()
      this.#toolNames.clear()
      this.#sawBaseInstructions = false
      this.#sawTools = false
      for (const item of payload.replacement_history ?? []) {
        this.#foldItem(item)
      }
    } else if (entry.type === 'response_item') {
      this.#foldItem(payload)
    }
  }

  #add(row: string, item: string, tokens: number): void {
    const items = this.#rows.get(row) ?? new Map<string, number>()
    items.set(item, (items.get(item) ?? 0) + tokens)
    this.#rows.set(row, items)
  }

  #foldItem(item: ResponseItem): void {
    const type = item.type ?? ''
    if (type === 'message') {
      for (const part of item.content ?? []) {
        this.#foldMessagePart(item.role, part)
      }
      return
    }
    if (type === 'additional_tools') {
      this.#sawTools = true
      this.#foldTools(item.tools ?? [])
      return
    }
    if (type === 'reasoning') {
      this.#add(MESSAGES, 'Reasoning', reasoningTokens(item))
      return
    }
    if (type.endsWith('_call_output')) {
      const name = (item.call_id && this.#toolNames.get(item.call_id)) || 'other'
      this.#add(TOOL_RESULTS, name, valueTokens(item.output))
      return
    }
    if (type.endsWith('_call')) {
      if (item.call_id && item.name) {
        this.#toolNames.set(item.call_id, item.name)
      }
      this.#add(MESSAGES, 'Tool calls', valueTokens(item.arguments ?? item.input ?? item.action))
      return
    }
    if (type.startsWith('compaction') || type === 'context_compaction') {
      this.#add(MESSAGES, 'Compacted history', reasoningTokens(item))
    }
  }

  #foldMessagePart(role: string | undefined, part: ContentPart): void {
    const tokens = partTokens(part)
    const text = part.text ?? ''
    if (role === 'assistant') {
      this.#add(MESSAGES, 'Agent replies', tokens)
    } else if (text.startsWith('<skills_instructions>')) {
      this.#add(SKILLS, 'skills list', tokens)
    } else if (text.startsWith('<tools>')) {
      this.#add(TOOLS, 'deferred tools list', tokens)
    } else if (text.startsWith('# AGENTS.md instructions')) {
      this.#add(MEMORY_FILES, 'AGENTS.md', tokens)
    } else if (role === 'developer' || role === 'system' || text.startsWith('<environment_context>')) {
      const isBase = text !== '' && text === this.#baseInstructions()
      this.#sawBaseInstructions ||= isBase
      this.#add(SYSTEM_PROMPT, isBase ? BASE_INSTRUCTIONS : instructionSection(text), tokens)
    } else {
      this.#add(MESSAGES, 'User messages', tokens)
    }
  }

  #foldTools(tools: readonly NamedTool[]): void {
    for (const tool of tools) {
      if (tool.name === 'functions' && tool.tools) {
        this.#foldTools(tool.tools)
      } else {
        this.#add(TOOLS, tool.name ?? 'other', valueTokens(JSON.stringify(tool)))
      }
    }
  }

  #baseInstructions(): string | undefined {
    const base = this.#meta?.base_instructions
    return typeof base === 'string' ? base : base?.text
  }

  // Older threads name the base instructions and the session's own tools only in the file's first line.
  #fromMeta(): Array<[string, ContextUsageItem[]]> {
    const text = this.#baseInstructions()
    const tools = this.#meta?.dynamic_tools ?? []
    return [
      [SYSTEM_PROMPT, this.#sawBaseInstructions || !text ? [] : [{ name: BASE_INSTRUCTIONS, tokens: textTokens(text) }]],
      [TOOLS, this.#sawTools ? [] : tools.map((tool) => ({ name: tool.name ?? 'other', tokens: textTokens(JSON.stringify(tool)) }))],
    ]
  }

  #result(): ContextRow[] | undefined {
    if (this.#rows.size === 0) {
      return undefined
    }
    const meta = new Map(this.#fromMeta())
    return ROW_ORDER.map((name) => {
      const items = [...(meta.get(name) ?? []), ...[...(this.#rows.get(name) ?? [])].map(([item, tokens]) => ({ name: item, tokens }))]
      return { name, tokens: items.reduce((sum, item) => sum + item.tokens, 0), items }
    }).filter((row) => row.tokens > 0)
  }
}
