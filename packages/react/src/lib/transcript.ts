import {
  assistantBlockId,
  LOCAL_COMMAND_OUTPUT,
  LOCAL_COMMAND_CAVEAT,
  ENGINE_CAPABILITIES,
  contextNoticeRowText,
  goalNoticeRow,
  keepUsageReading,
  mergeUsage,
  orderUsageWindows,
} from '@workerdeck/protocol'
import type {
  ApiMessage,
  ByModel,
  ChecklistItem,
  ContentBlock,
  ContextUsage,
  EngineCapabilities,
  FilePatch,
  MessageAttachment,
  MessageAuthor,
  MessageOrigin,
  ModelOption,
  ParkedQuestion,
  PermissionMode,
  PermissionRequest,
  ProfileEngine,
  RateLimitInfo,
  SessionEvent,
  SessionGoal,
  SessionInfo,
  SessionStatus,
  ShellInfo,
  SkillInfo,
  SlashCommandInfo,
  ToolExecutionBackend,
  ToolExecutionOutput,
  ToolResultBlock,
  UsageWindowRow,
} from '@workerdeck/protocol'

export type ToolResultImageRef = { partIndex: number; mediaType: string; bytes: number; sourceSeq: number }

export type TranscriptItem =
  | {
      kind: 'user'
      id: string
      text: string
      attachments?: MessageAttachment[]
      origin?: MessageOrigin
      author?: MessageAuthor
      // Optional, not `string | null` like the other kinds: there forgetting to stamp it must not typecheck; here almost every prompt has no parent.
      parentToolUseId?: string
      // Sent while a turn ran and not yet taken by the engine; cleared by `input_consumed`.
      queued?: true
    }
  | {
      kind: 'assistant_text'
      id: string
      text: string
      streaming: boolean
      parentToolUseId: string | null
    }
  | { kind: 'thinking'; id: string; text: string; parentToolUseId: string | null; addressed?: true }
  | {
      kind: 'tool_call'
      id: string
      name: string
      input: unknown
      parentToolUseId: string | null
      // The event's own `ts`, never a receive time - replay-stable, stamped at creation only; absent reads as "no elapsed", never as the epoch.
      ts?: number
      status: 'running' | 'pending' | 'settled' | 'failed'
      result?: {
        text: string
        isError: boolean
        truncated?: boolean
        totalChars?: number
        sourceSeq?: number
        images?: ReadonlyArray<ToolResultImageRef>
      }
      patch?: FilePatch
      executionId?: string
      backend?: ToolExecutionBackend
      logs?: string[]
      liveTail?: string
      // The person who answered its approval, when the gateway names people.
      answeredBy?: { author: MessageAuthor; behavior: 'allow' | 'deny' }
    }
  | {
      kind: 'turn_result'
      id: string
      subtype: string
      isError: boolean
      durationMs: number
      totalCostUsd: number
      costUsd?: number
      errors?: string[]
    }
  | { kind: 'notice'; id: string; level: 'info' | 'error'; text: string }
  | {
      kind: 'compaction'
      id: string
      parentToolUseId: string | null
      pending?: boolean
      trigger?: 'manual' | 'auto'
      preTokens?: number
      postTokens?: number
      error?: string
    }
  | { kind: 'file_delivered'; id: string; path: string; bytes: number; description?: string }
  | {
      kind: 'shell'
      id: string
      shell: ShellInfo
      text: string
      truncated: boolean
      expanded?: string
      // The record is gone from the gateway: swept past its TTL, or minted by a gateway this client is not talking to.
      missing?: boolean
    }

export type ProducedFileRef = {
  fileId: string
  mediaType?: string
  bytes?: number
}

export type TranscriptState = {
  status: SessionStatus
  statusDetail?: string
  engineAsleep?: boolean
  model?: string
  effort?: string | null
  cwd?: string
  sdkSessionId?: string
  engine?: ProfileEngine
  capabilities: EngineCapabilities
  session?: SessionInfo
  models?: ModelOption[]
  commands?: SlashCommandInfo[]
  skills?: SkillInfo[]
  questions?: ParkedQuestion[]
  checklist?: ChecklistItem[]
  goal?: SessionGoal | null
  // Only what the client cannot derive: host- and MCP-declared titles. `toolTitle()` folds the
  // built-in table in on top of this.
  toolTitles?: Record<string, string>
  // Keyed by the absolute path the runner reported: a tool card looks up the `savedPath` in its input and resolves it via `client.producedFileUrl`.
  producedFiles?: Record<string, ProducedFileRef>

  defaultModel?: string
  permissionMode?: PermissionMode
  contextUsage?: ContextUsage
  rateLimits?: Record<string, RateLimitInfo>
  rateLimitsUpdatedAt?: number
  subscriptionType?: string
  items: TranscriptItem[]
  pendingApprovals: PermissionRequest[]
  totalCostUsd: number
  costUsd?: number
  usageByModel?: ByModel
  lastSeq: number
}

export const initialTranscriptState: TranscriptState = {
  status: 'starting',
  capabilities: ENGINE_CAPABILITIES.claude,
  items: [],
  pendingApprovals: [],
  totalCostUsd: 0,
  lastSeq: 0,
}

const STREAMING_ID = 'streaming'
const STREAMING_THINKING_ID = 'streaming-thinking'

const LOCAL_COMMAND_ELEMENT = /<local-command-(stdout|stderr)>([\s\S]*?)<\/local-command-\1>/g

const SHELL_MORE_OUTPUT = /^\[\.\.\. more output \.\.\.\]$/
const SHELL_END_LINE = /^\[(exit -?\d+|killed|timed out|ended|failed to start)[^\]]*\]$/

export type ShellItem = Extract<TranscriptItem, { kind: 'shell' }>

// The row's text is core's `shellInlineText`: one framed element whose first line is the command and whose
// last is the end line, both of which the row draws from the record instead.
export function shellRowText(shell: ShellInfo, text: string): { text: string; truncated: boolean } {
  const body = LOCAL_COMMAND_OUTPUT.exec(text.trim())?.[2] ?? text
  const lines = body.split('\n')
  if (lines[0]?.startsWith('$ ')) {
    lines.shift()
  }
  if (shell.status === 'exited' && lines.length > 0 && SHELL_END_LINE.test(lines[lines.length - 1]!)) {
    lines.pop()
  }
  let truncated = false
  const kept = lines.filter((line) => {
    if (!SHELL_MORE_OUTPUT.test(line)) {
      return true
    }
    truncated = true
    return false
  })
  return { text: kept.join('\n').trimEnd(), truncated }
}

function shellItem(id: string, shell: ShellInfo, text: string, previous: ShellItem | undefined): ShellItem {
  const row = shellRowText(shell, text)
  return {
    kind: 'shell',
    id,
    shell,
    text: row.text,
    truncated: row.truncated,
    // Carried across the re-emit: a row the reader expanded must not collapse under them when the shell ticks.
    ...(previous?.expanded !== undefined && { expanded: previous.expanded }),
  }
}

function findShell(items: readonly TranscriptItem[], shellId: string): ShellItem | undefined {
  return items.find((item): item is ShellItem => item.kind === 'shell' && item.shell.id === shellId)
}

const COMMAND_NAME = /<command-name>([\s\S]*?)<\/command-name>/
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/
// A message whose first text block is the deferred `!` flush is synthetic as a whole, but the block after it is
// the person's own message. Only that shape earns the exemption - `<task-notification>` and the rest stay hidden.
function carriesCaveat(content: ApiMessage['content']): boolean {
  return contentToBlocks(content).some(
    (block) => block.type === 'text' && (block as { text: string }).text.trimStart().startsWith(LOCAL_COMMAND_CAVEAT),
  )
}

function streamingTextId(parentToolUseId: string | null): string {
  return parentToolUseId == null ? STREAMING_ID : `${STREAMING_ID}:${parentToolUseId}`
}
function streamingThinkingId(parentToolUseId: string | null): string {
  return parentToolUseId == null ? STREAMING_THINKING_ID : `${STREAMING_THINKING_ID}:${parentToolUseId}`
}
function isStreamingItem(item: TranscriptItem): boolean {
  return (
    (item.kind === 'assistant_text' && item.id.startsWith(STREAMING_ID)) ||
    (item.kind === 'thinking' && item.id.startsWith(STREAMING_THINKING_ID))
  )
}

// A thought is live while its turn runs and nothing has streamed after it in its own lane (the main turn or one subagent).
export function liveThoughtIds(state: Pick<TranscriptState, 'status' | 'items'>): string[] {
  if (state.status !== 'running') {
    return []
  }
  const decided = new Set<string | null>()
  const live: string[] = []
  for (let index = state.items.length - 1; index >= 0; index--) {
    const item = state.items[index]!
    if (item.kind === 'turn_result') {
      break
    }
    if ((item.kind !== 'thinking' && item.kind !== 'assistant_text') || !isStreamingItem(item) || decided.has(item.parentToolUseId)) {
      continue
    }
    decided.add(item.parentToolUseId)
    if (item.kind === 'thinking') {
      live.push(item.id)
    }
  }
  return live.reverse()
}

export function blockText(content: ToolResultBlock['content']): string {
  if (content === undefined) {
    return ''
  }
  if (typeof content === 'string') {
    return content
  }
  return content
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n')
}

function imageRefsOf(content: ToolResultBlock['content'], seq: number): ReadonlyArray<ToolResultImageRef> | undefined {
  if (!Array.isArray(content)) {
    return undefined
  }
  const refs = content.flatMap((part) =>
    part.type === 'image_ref'
      ? [
          {
            partIndex: Number(part.part_index),
            mediaType: String(part.media_type ?? 'application/octet-stream'),
            bytes: Number(part.bytes ?? 0),
            sourceSeq: seq,
          },
        ]
      : [],
  )
  return refs.length > 0 ? refs : undefined
}

function contentToBlocks(content: string | ContentBlock[]): ContentBlock[] {
  return typeof content === 'string' ? [{ type: 'text', text: content }] : content
}

function outputText(output: ToolExecutionOutput): string {
  if (output.type === 'text') {
    return output.value
  }
  try {
    return JSON.stringify(output.value)
  } catch {
    return String(output.value)
  }
}

function slashCommandText(text: string): string | undefined {
  const name = COMMAND_NAME.exec(text)?.[1]?.trim()
  if (!name) {
    return undefined
  }
  const args = COMMAND_ARGS.exec(text)?.[1]?.trim()
  return args ? `${name} ${args}` : name
}

// Streaming ids are unique per agent and the in-flight row sits at the tail, so a token scans a few items, not the transcript.
function findLastIndexOf(items: readonly TranscriptItem[], kind: TranscriptItem['kind'], id: string): number {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]
    if (item?.id === id && item.kind === kind) {
      return index
    }
  }
  return -1
}

function replaceAt(items: TranscriptItem[], index: number, item: TranscriptItem): TranscriptItem[] {
  if (index === -1) {
    return [...items, item]
  }
  const next = [...items]
  next[index] = item
  return next
}

function upsert(items: TranscriptItem[], item: TranscriptItem): TranscriptItem[] {
  const index = items.findIndex((existing) => existing.id === item.id && existing.kind === item.kind)
  return replaceAt(items, index, item)
}

export function seedFromSessionInfo(state: TranscriptState, info: SessionInfo): TranscriptState {
  // No event carries the engine - the snapshot is the only source.
  const engine = info.engine ?? state.engine
  return {
    ...state,
    // With held state (reconnect, warm cache seed) the held status stands: any change since is a `status_changed` in the replay span - events stay the one authority.
    status: state.lastSeq === 0 ? info.status : state.status,
    engineAsleep: state.lastSeq === 0 ? info.engineAsleep : state.engineAsleep,
    goal: state.lastSeq === 0 || state.goal === undefined ? info.goal : state.goal,
    model: state.model ?? info.model,
    effort: state.effort !== undefined ? state.effort : info.effort,
    permissionMode: state.permissionMode ?? info.permissionMode,
    cwd: state.cwd ?? info.cwd,
    sdkSessionId: state.sdkSessionId ?? info.sdkSessionId,
    engine,
    capabilities: info.capabilities ?? ENGINE_CAPABILITIES[engine ?? 'claude'],
    // Spend outlives the log a replay is built from: a dormant wake starts a fresh log with no `turn_result` in it,
    // so the snapshot is the only thing that still knows what the session cost before it slept.
    totalCostUsd: state.totalCostUsd || (info.totalCostUsd ?? 0),
    costUsd: state.costUsd ?? info.costUsd,
    usageByModel: state.usageByModel ?? info.usageByModel,
    session: info,
  }
}

type UserItem = Extract<TranscriptItem, { kind: 'user' }>

function withoutQueued(item: UserItem): UserItem {
  const { queued, ...rest } = item
  void queued
  return rest
}

// The user's messages the engine still holds, oldest first.
export function queuedMessages(state: Pick<TranscriptState, 'items'>): UserItem[] {
  return state.items.filter((item): item is UserItem => item.kind === 'user' && item.queued === true)
}

export function rateLimitWindows(state: Pick<TranscriptState, 'rateLimits' | 'rateLimitsUpdatedAt'>): UsageWindowRow[] {
  return orderUsageWindows(mergeUsage({ rateLimits: state.rateLimits, updatedAt: state.rateLimitsUpdatedAt }, undefined))
}

export function hydrateToolResult(state: TranscriptState, toolUseId: string, text: string): TranscriptState {
  let changed = false
  const items = state.items.map((item) => {
    if (item.kind !== 'tool_call' || item.id !== toolUseId || !item.result?.truncated) {
      return item
    }
    changed = true
    // `images` survives the text hydration: the refs carry their own `sourceSeq` because the result's clears here, and without them the row's pictures are unloadable.
    return {
      ...item,
      result: {
        text,
        isError: item.result.isError,
        ...(item.result.images && { images: item.result.images }),
      },
    }
  })
  return changed ? { ...state, items } : state
}

// `shell` absent is the 404: the record was swept or belongs to a gateway generation this one cannot answer for.
export function hydrateShellRow(state: TranscriptState, shellId: string, shell: ShellInfo | undefined): TranscriptState {
  const current = findShell(state.items, shellId)
  if (!current) {
    return state
  }
  const next: ShellItem = shell === undefined ? { ...current, missing: true } : { ...current, shell, missing: undefined }
  return { ...state, items: state.items.map((item) => (item === current ? next : item)) }
}

export function hydrateShellOutput(state: TranscriptState, shellId: string, text: string): TranscriptState {
  const current = findShell(state.items, shellId)
  if (!current) {
    return state
  }
  return { ...state, items: state.items.map((item) => (item === current ? { ...current, expanded: text, missing: undefined } : item)) }
}

export function applyEvent(state: TranscriptState, event: SessionEvent): TranscriptState {
  if (event.seq <= state.lastSeq) {
    return state
  }
  const base: TranscriptState = { ...state, lastSeq: event.seq }

  switch (event.type) {
    case 'system_init': {
      return {
        ...base,
        model: event.model,
        cwd: event.cwd,
        sdkSessionId: event.sdkSessionId,
        permissionMode: event.permissionMode,
      }
    }

    case 'status_changed': {
      return { ...base, status: event.status, statusDetail: event.detail }
    }

    case 'engine_sleep': {
      return { ...base, engineAsleep: event.asleep || undefined }
    }

    case 'input_consumed': {
      const taken = new Set(event.uuids)
      return {
        ...base,
        items: base.items.map((item) => (item.kind === 'user' && item.queued && taken.has(item.id) ? withoutQueued(item) : item)),
      }
    }

    case 'capabilities': {
      return {
        ...base,
        models: event.models,
        commands: event.commands,
        defaultModel: event.defaultModel ?? base.defaultModel,
      }
    }

    case 'skills': {
      return { ...base, skills: event.skills }
    }

    case 'questions': {
      return { ...base, questions: event.open.length ? event.open : undefined }
    }

    case 'checklist': {
      return { ...base, checklist: event.items.length > 0 ? event.items : undefined }
    }

    case 'goal_changed': {
      if (!event.notice) {
        return { ...base, goal: event.goal }
      }
      const row = goalNoticeRow(event.notice, event.goal)
      return { ...base, goal: event.goal, items: [...base.items, { kind: 'notice', id: `goal-${event.seq}`, ...row }] }
    }

    case 'tool_titles': {
      return { ...base, toolTitles: { ...base.toolTitles, ...event.titles } }
    }

    case 'file_produced': {
      return {
        ...base,
        producedFiles: {
          ...base.producedFiles,
          [event.path]: {
            fileId: event.fileId,
            ...(event.mediaType ? { mediaType: event.mediaType } : {}),
            ...(event.bytes !== undefined ? { bytes: event.bytes } : {}),
          },
        },
      }
    }

    case 'model_changed': {
      return event.model === undefined ? base : { ...base, model: event.model }
    }

    case 'effort_changed': {
      return { ...base, effort: event.effort }
    }

    case 'permission_mode_changed': {
      return { ...base, permissionMode: event.mode }
    }

    case 'context_usage': {
      return { ...base, contextUsage: event.usage }
    }

    case 'rate_limit': {
      const key = event.info.rateLimitType
      if (!key || keepUsageReading(base.rateLimits?.[key], event.info)) {
        return base
      }
      return {
        ...base,
        rateLimits: { ...base.rateLimits, [key]: event.info },
        rateLimitsUpdatedAt: event.ts,
      }
    }

    case 'plan_info': {
      return { ...base, subscriptionType: event.subscriptionType }
    }

    case 'conversation_reset': {
      return {
        ...base,
        items:
          event.agentReason === undefined
            ? []
            : [{ kind: 'notice', id: `reset-${event.seq}`, level: 'info', text: agentResetNotice(event.agentReason) }],
        contextUsage: undefined,
        checklist: undefined,
        goal: null,
        sdkSessionId: event.sdkSessionId ?? base.sdkSessionId,
      }
    }

    // Appends where the reset above empties, and leaves `contextUsage` alone: the engine reports post-compaction occupancy itself.
    case 'context_compacted': {
      return {
        ...base,
        items: upsert(base.items, {
          kind: 'compaction',
          id: event.uuid,
          parentToolUseId: event.parentToolUseId ?? null,
          pending: event.pending,
          trigger: event.trigger,
          preTokens: event.preTokens,
          postTokens: event.postTokens,
          error: event.error,
        }),
      }
    }

    case 'context_notice': {
      return {
        ...base,
        items: upsert(base.items, { kind: 'notice', id: event.uuid, level: 'info', text: contextNoticeRowText(event.text) }),
      }
    }

    case 'user_message': {
      let items = base.items
      for (const block of contentToBlocks(event.message.content)) {
        if (block.type === 'tool_result') {
          const toolResult = block as ToolResultBlock
          const isError = toolResult.is_error === true
          items = items.map((item) =>
            item.kind === 'tool_call' && item.id === toolResult.tool_use_id
              ? {
                  ...item,
                  liveTail: undefined,
                  status: isError ? 'failed' : 'settled',
                  result: {
                    text: blockText(toolResult.content),
                    isError,
                    ...(toolResult.truncated && {
                      truncated: true as const,
                      totalChars: toolResult.total_chars,
                      sourceSeq: event.seq,
                    }),
                    ...(imageRefsOf(toolResult.content, event.seq) && {
                      images: imageRefsOf(toolResult.content, event.seq),
                    }),
                  },
                  ...(event.patch && { patch: event.patch }),
                }
              : item,
          )
        } else if (block.type === 'text') {
          const text = (block as { text: string }).text
          const rowId = event.uuid ?? `user-${event.seq}`
          // Both branches sit ahead of the synthetic guard on purpose. A `!` shell run is emitted synthetic so it
          // scores zero activity and zero prose, but it is the one synthetic message a person is meant to see; and
          // on resume the SDK hands back the shell output and the user's own text as one message, which
          // `isSyntheticUserText` then marks synthetic whole. Without this the user's own words vanish on reload.
          const localOutput = LOCAL_COMMAND_OUTPUT.exec(text.trim())
          if (event.shell) {
            const existing = items.find((item): item is ShellItem => item.kind === 'shell' && item.id === rowId)
            items = upsert(items, shellItem(rowId, event.shell, text, existing))
          } else if (localOutput) {
            items = upsert(items, {
              kind: 'notice',
              id: rowId,
              level: localOutput[1] === 'stderr' ? 'error' : 'info',
              text: localOutput[2].trim(),
            })
          } else if (text.trimStart().startsWith(LOCAL_COMMAND_CAVEAT)) {
            let index = 0
            for (const match of text.matchAll(LOCAL_COMMAND_ELEMENT)) {
              items = upsert(items, {
                kind: 'notice',
                id: `${rowId}#${index++}`,
                level: match[1] === 'stderr' ? 'error' : 'info',
                text: match[2].trim(),
              })
            }
          } else if (!event.synthetic || carriesCaveat(event.message.content)) {
            items = upsert(items, {
              kind: 'user',
              id: event.uuid ?? `user-${event.seq}`,
              text: slashCommandText(text) ?? text,
              attachments: event.attachments,
              ...(event.origin && { origin: event.origin }),
              ...(event.author && { author: event.author }),
              ...(event.parentToolUseId != null && {
                parentToolUseId: event.parentToolUseId,
              }),
              ...(event.queued && event.uuid && { queued: true as const }),
            })
          }
        }
      }
      return { ...base, items }
    }

    case 'assistant_message': {
      const streamingText = streamingTextId(event.parentToolUseId)
      const streamingThought = streamingThinkingId(event.parentToolUseId)
      let streamedThinking =
        base.items.find(
          (item): item is Extract<TranscriptItem, { kind: 'thinking' }> => item.kind === 'thinking' && item.id === streamingThought,
        )?.text ?? ''
      let items = base.items.filter(
        (item) =>
          !(item.kind === 'assistant_text' && item.id === streamingText) && !(item.kind === 'thinking' && item.id === streamingThought),
      )
      const blocks = contentToBlocks(event.message.content)
      blocks.forEach((block, index) => {
        const id = assistantBlockId(event.uuid, index)
        if (block.type === 'text') {
          items = upsert(items, {
            kind: 'assistant_text',
            id,
            text: (block as { text: string }).text,
            streaming: false,
            parentToolUseId: event.parentToolUseId,
          })
        } else if (block.type === 'thinking') {
          const text = (block as { thinking: string }).thinking || streamedThinking
          streamedThinking = ''
          if (text.trim() === '') {
            return
          }
          items = upsert(items, {
            kind: 'thinking',
            id,
            text,
            parentToolUseId: event.parentToolUseId,
            ...((block as { addressed?: true }).addressed && { addressed: true }),
          })
        } else if (block.type === 'tool_use') {
          const toolUse = block as { id: string; name: string; input: unknown }
          items = upsert(items, {
            kind: 'tool_call',
            id: toolUse.id,
            name: toolUse.name,
            input: toolUse.input,
            parentToolUseId: event.parentToolUseId,
            status: 'running',
            ts: event.ts,
          })
        }
      })
      return { ...base, items }
    }

    case 'stream_delta': {
      const delta = event.event as {
        type: string
        delta?: { type?: string; text?: string; thinking?: string }
      }
      if (delta.type !== 'content_block_delta') {
        return base
      }
      if (delta.delta?.type === 'text_delta') {
        const id = streamingTextId(event.parentToolUseId)
        const index = findLastIndexOf(base.items, 'assistant_text', id)
        const existing = index === -1 ? undefined : (base.items[index] as Extract<TranscriptItem, { kind: 'assistant_text' }>)
        const item: TranscriptItem = {
          kind: 'assistant_text',
          id,
          text: (existing?.text ?? '') + (delta.delta.text ?? ''),
          streaming: true,
          parentToolUseId: event.parentToolUseId,
        }
        return { ...base, items: replaceAt(base.items, index, item) }
      }
      if (delta.delta?.type === 'thinking_delta') {
        const id = streamingThinkingId(event.parentToolUseId)
        const index = findLastIndexOf(base.items, 'thinking', id)
        const existing = index === -1 ? undefined : (base.items[index] as Extract<TranscriptItem, { kind: 'thinking' }>)
        const text = (existing?.text ?? '') + (delta.delta.thinking ?? '')
        // Whitespace-only (encrypted) thinking creates no item - `turn_result` would finalize a permanent empty row; text rebuilds from `existing`, so skipping loses nothing.
        if (text.trim() === '') {
          return base
        }
        const item: TranscriptItem = {
          kind: 'thinking',
          id,
          text,
          parentToolUseId: event.parentToolUseId,
        }
        return { ...base, items: replaceAt(base.items, index, item) }
      }
      return base
    }

    case 'turn_result': {
      return {
        ...base,
        totalCostUsd: event.totalCostUsd,
        costUsd: event.costUsd ?? base.costUsd,
        usageByModel: event.usageByModel ?? base.usageByModel,
        items: [
          ...base.items.map((item) => {
            if (!isStreamingItem(item)) {
              return item
            }
            const agent = 'parentToolUseId' in item && item.parentToolUseId ? `-${item.parentToolUseId}` : ''
            return item.kind === 'assistant_text'
              ? { ...item, id: `text-${event.seq}${agent}`, streaming: false }
              : { ...item, id: `thinking-${event.seq}${agent}` }
          }),
          {
            kind: 'turn_result',
            id: `turn-${event.seq}`,
            subtype: event.subtype,
            isError: event.isError,
            durationMs: event.durationMs,
            totalCostUsd: event.totalCostUsd,
            costUsd: event.costUsd,
            errors: event.errors,
          },
        ],
      }
    }

    case 'permission_requested': {
      return { ...base, pendingApprovals: [...base.pendingApprovals, event.request] }
    }

    case 'permission_resolved': {
      const pendingApprovals = base.pendingApprovals.filter((r) => r.id !== event.requestId)
      const toolUseId = base.pendingApprovals.find((r) => r.id === event.requestId)?.toolUseId
      const author = event.author
      if (!author || toolUseId === undefined) {
        return { ...base, pendingApprovals }
      }
      const answeredBy = { author, behavior: event.behavior }
      return {
        ...base,
        pendingApprovals,
        items: base.items.map((item) => (item.kind === 'tool_call' && item.id === toolUseId ? { ...item, answeredBy } : item)),
      }
    }

    case 'tool_output': {
      const at = base.items.findIndex((item) => item.kind === 'tool_call' && item.id === event.toolUseId)
      const target = base.items[at]
      if (target?.kind !== 'tool_call' || (target.status !== 'running' && target.status !== 'pending') || target.liveTail === event.tail) {
        return base
      }
      const items = base.items.slice()
      items[at] = { ...target, liveTail: event.tail }
      return { ...base, items }
    }

    case 'execution_dispatched': {
      return {
        ...base,
        items: base.items.map((item) =>
          item.kind === 'tool_call' && item.id === event.executionId
            ? {
                ...item,
                status: 'pending',
                executionId: event.executionId,
                backend: event.backend,
              }
            : item,
        ),
      }
    }

    case 'execution_result': {
      return {
        ...base,
        items: base.items.map((item) =>
          item.kind === 'tool_call' && item.id === event.executionId
            ? {
                ...item,
                status: 'settled',
                executionId: event.executionId,
                result: { text: outputText(event.output), isError: false },
                logs: event.logs ?? item.logs,
              }
            : item,
        ),
      }
    }

    case 'execution_failed': {
      return {
        ...base,
        items: base.items.map((item) =>
          item.kind === 'tool_call' && item.id === event.executionId
            ? {
                ...item,
                status: 'failed',
                executionId: event.executionId,
                result: { text: `${event.reason}: ${event.error}`, isError: true },
                logs: event.logs ?? item.logs,
              }
            : item,
        ),
      }
    }

    case 'file_delivered': {
      return {
        ...base,
        items: [
          ...base.items,
          {
            kind: 'file_delivered',
            id: `file-${event.seq}`,
            path: event.path,
            bytes: event.bytes,
            description: event.description,
          },
        ],
      }
    }

    case 'session_error': {
      return {
        ...base,
        items: [...base.items, { kind: 'notice', id: `err-${event.seq}`, level: 'error', text: event.message }],
      }
    }

    case 'session_closed': {
      return {
        ...base,
        items: [
          ...base.items,
          {
            kind: 'notice',
            id: `closed-${event.seq}`,
            level: 'info',
            text: `Session closed (${event.reason})`,
          },
        ],
      }
    }

    case 'sdk_event':
    default: {
      return base
    }
  }
}

function agentResetNotice(reason: string): string {
  return `The agent cleared its context: ${reason}`
}
