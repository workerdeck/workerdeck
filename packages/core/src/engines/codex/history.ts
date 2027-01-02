import { type ApiMessage, errorMessage, type MessageAuthor, type SessionEventBody } from '@workerdeck/protocol'
import { randomUUID } from 'node:crypto'
import { withoutPeerContext, type RestoredText } from '../../lib/peers.ts'
import { replayedAuthor } from '../../lib/authors.ts'
import { isSyntheticUserText } from '../../lib/normalize.ts'
import { historyUserText, itemCompleted, producedFileEvent, type ItemSink } from './items.ts'
import { CodexAgentTracker } from './subagents.ts'
import type { AppServerConnection, AppServerHistoryTurn, AppServerUserMessageItem } from './types.ts'

export type ResumedHistory = { turns: AppServerHistoryTurn[]; partial: boolean }

export type HistorySink = ItemSink & {
  closed(): boolean
  setReplaying(replaying: boolean): void
}

export type LoadedHistory = { turns: AppServerHistoryTurn[]; incomplete?: string }

// A resume answers with the newest page only; `thread/read` is the one call that returns the whole thread.
export async function loadHistory(
  connection: AppServerConnection,
  threadId: string | undefined,
  resumed: ResumedHistory | undefined,
): Promise<LoadedHistory> {
  const turns = resumed?.turns ?? []
  if (!resumed?.partial) {
    return { turns }
  }
  try {
    const read = (await connection.request('thread/read', { threadId, includeTurns: true })) as {
      thread?: { turns?: AppServerHistoryTurn[] }
    }
    const full = read?.thread?.turns
    if (Array.isArray(full) && full.length >= turns.length) {
      return { turns: full }
    }
    return { turns, incomplete: 'thread/read returned less history than the resume page' }
  } catch (error) {
    return { turns, incomplete: errorMessage(error) }
  }
}

export async function readThreadTurns(connection: AppServerConnection, threadId: string | undefined): Promise<AppServerHistoryTurn[]> {
  const read = (await connection.request('thread/read', { threadId, includeTurns: true })) as {
    thread?: { turns?: AppServerHistoryTurn[] }
  }
  return Array.isArray(read?.thread?.turns) ? read.thread.turns : []
}

export function incompleteHistoryNotice(reason: string): string {
  return `Resumed thread history is incomplete: older turns could not be loaded (${reason})`
}

export function asReplay(body: SessionEventBody): SessionEventBody {
  return body.type === 'assistant_message' || body.type === 'user_message' ? { ...body, replay: true } : body
}

export function codexHistoryEvents(
  turns: readonly AppServerHistoryTurn[],
  options: { threadId?: string; model?: string; firstAuthor?: MessageAuthor } = {},
): SessionEventBody[] {
  const events: SessionEventBody[] = []
  const produced = new Set<string>()
  let replaying = false
  const sink: HistorySink = {
    agents: new CodexAgentTracker(),
    model: () => options.model,
    rootThreadId: () => options.threadId,
    replaying: () => replaying,
    partials: () => true,
    emit: (body) => {
      events.push(replaying ? asReplay(body) : body)
    },
    fileProduced: (path, toolUseId) => {
      if (!produced.has(path)) {
        produced.add(path)
        events.push(producedFileEvent(path, toolUseId))
      }
    },
    finalText: () => {},
    closed: () => false,
    setReplaying: (value) => {
      replaying = value
    },
  }
  replayTurns(sink, turns, options.firstAuthor)
  return events
}

export function replayTurns(sink: HistorySink, turns: readonly AppServerHistoryTurn[], firstAuthor?: MessageAuthor): void {
  for (const turn of turns) {
    if (sink.closed()) {
      return
    }
    const scope = { nonce: randomUUID(), toolUseEmitted: new Set<string>(), sectionIndex: new Map<string, number>() }
    sink.setReplaying(true)
    try {
      for (const item of turn.items ?? []) {
        if (item.type !== 'userMessage') {
          itemCompleted(sink, item, scope)
          continue
        }
        const restored = withoutPeerContextItem(item)
        const { origin, notice } = restored
        const text = historyUserText(restored.item)
        if (text) {
          const message: ApiMessage = { role: 'user', content: text }
          const synthetic = isSyntheticUserText(message)
          const author = synthetic ? undefined : replayedAuthor(message, restored, firstAuthor)
          sink.emit({
            type: 'user_message',
            message,
            parentToolUseId: null,
            ...(origin ? { origin } : {}),
            ...(author ? { author } : {}),
            ...(synthetic ? { synthetic: true } : {}),
            uuid: `${scope.nonce}:${item.id}`,
          })
        }
        if (notice) {
          sink.emit(notice)
        }
      }
    } finally {
      sink.setReplaying(false)
    }
  }
}

function withoutPeerContextItem(item: AppServerUserMessageItem): Omit<RestoredText, 'text'> & { item: AppServerUserMessageItem } {
  if (!Array.isArray(item.content)) {
    return { item }
  }
  const found: Omit<RestoredText, 'text'> = {}
  const content = item.content.map((part) => {
    const candidate = part as { type?: string; text?: unknown } | null
    if (candidate?.type !== 'text' || typeof candidate.text !== 'string') {
      return part
    }
    const { text, origin, author, notice } = withoutPeerContext(candidate.text)
    found.origin ??= origin
    found.author ??= author
    found.notice ??= notice
    return { ...candidate, text }
  })
  return { item: { ...item, content }, ...found }
}
