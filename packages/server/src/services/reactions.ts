import type { Runner } from '@workerdeck/core'
import {
  isJobRun,
  reactionTargets,
  REACTION_EMOJI,
  readAuthor,
  sameAuthor,
  validReactionId,
  type MessageAuthor,
  type ReactionTarget,
  type ReactionEmoji,
  type SetReactionRequest,
  type ReactionsFrame,
  type SessionInfo,
  type SessionEventBody,
} from '@workerdeck/protocol'
import { fail } from '../lib/http.ts'
import { engineOf } from '../lib/profile-env.ts'
import type { Presence } from './presence.ts'
import type { ConversationEntry, SessionRecords } from './session-records.ts'

type StoredReaction = ReactionTarget & { emoji: ReactionEmoji; author: MessageAuthor }
export type StoredReactions = { n: number; revision: number; items: StoredReaction[] }
type Listener = (snapshot: ReactionsFrame) => void

const MAX_ITEMS = 256
const MAX_BYTES = 64 * 1024

export function supportsReactions(info: SessionInfo): boolean {
  const engine = engineOf(info)
  return (engine === 'claude' || engine === 'provider') && !isJobRun(info)
}

function validMark(value: unknown): value is ReactionTarget & { emoji: ReactionEmoji } {
  if (!value || typeof value !== 'object') {
    return false
  }
  const { kind, id, emoji } = value as Partial<StoredReaction>
  return (
    (kind === 'user' || kind === 'assistant_text' || kind === 'tool_call') &&
    validReactionId(id) &&
    !!emoji &&
    REACTION_EMOJI.includes(emoji)
  )
}

export function isReactionRequest(value: unknown): value is SetReactionRequest {
  return (
    validMark(value) &&
    Object.keys(value).length === 5 &&
    'present' in value &&
    typeof value.present === 'boolean' &&
    'expectedSelfKey' in value &&
    typeof value.expectedSelfKey === 'string'
  )
}

function readState(value: StoredReactions | undefined, n: number): StoredReactions {
  if (value?.n !== n || !Number.isSafeInteger(value.revision) || value.revision < 0 || !Array.isArray(value.items)) {
    return { n, revision: 0, items: [] }
  }
  const items: StoredReaction[] = []
  for (const item of value.items.slice(0, MAX_ITEMS)) {
    if (!validMark(item)) {
      continue
    }
    const author = readAuthor(item.author)
    if (author) {
      items.push({ kind: item.kind, id: item.id, emoji: item.emoji, author })
    }
  }
  return { n, revision: value.revision, items }
}

export function changeReactions(state: StoredReactions, request: SetReactionRequest, author: MessageAuthor): StoredReactions {
  const { kind, id, emoji, present } = request
  const index = state.items.findIndex(
    (item) => item.kind === kind && item.id === id && item.emoji === emoji && sameAuthor(item.author, author),
  )
  if ((index !== -1) === present) {
    return state
  }
  const items = present ? [...state.items, { kind, id, emoji, author }] : state.items.filter((_, i) => i !== index)
  const next = { n: state.n, revision: state.revision + 1, items }
  if (present && (items.length > MAX_ITEMS || Buffer.byteLength(JSON.stringify(next)) > MAX_BYTES)) {
    fail(409, 'conversation reaction limit reached')
  }
  return next
}

class Targets {
  #ids = new Set<string>()

  add(event: SessionEventBody): boolean {
    if (event.type === 'conversation_reset') {
      this.#ids.clear()
      return true
    }
    const size = this.#ids.size
    for (const { kind, id } of reactionTargets(event)) {
      this.#ids.add(`${kind}:${id}`)
    }
    return size !== this.#ids.size
  }

  has({ kind, id }: ReactionTarget): boolean {
    return this.#ids.has(`${kind}:${id}`)
  }
}

function project(presence: Presence, targets: Targets, state: StoredReactions): ReactionsFrame {
  const items = state.items
    .filter((item) => targets.has(item))
    .map(({ kind, id, emoji, author }) => ({ kind, id, emoji, by: presence.person(author)! }))
  return { type: 'reactions', conversation: state.n, revision: state.revision, items }
}

export function historyReactions(
  presence: Presence,
  entry: ConversationEntry,
  events: readonly SessionEventBody[],
): ReactionsFrame | undefined {
  if (!entry.reactions || (entry.engine !== 'claude' && entry.engine !== 'provider')) {
    return undefined
  }
  const targets = new Targets()
  for (const event of events) {
    targets.add(event)
  }
  const frame = project(presence, targets, readState(entry.reactions, entry.n))
  return frame.items.length ? frame : undefined
}

export class ReactionLimits {
  #actors = new Map<string, number>()
  #session = 0

  take(key: string): boolean {
    const now = performance.now()
    const actor = Math.max(now, this.#actors.get(key) ?? 0) + 500
    const session = Math.max(now, this.#session) + 100
    if (actor > now + 2500 || session > now + 2000) {
      return false
    }
    for (const [id, until] of this.#actors) {
      if (until <= now) {
        this.#actors.delete(id)
      }
    }
    this.#actors.set(key, actor)
    this.#session = session
    return true
  }
}

export class Reactions {
  #channels = new WeakMap<Runner, ReactionChannel>()
  #records: SessionRecords
  #presence: Presence

  #onError: (error: unknown) => void

  constructor(records: SessionRecords, presence: Presence, onError: (error: unknown) => void = () => {}) {
    this.#records = records
    this.#presence = presence
    this.#onError = onError
  }

  watch(runner: Runner): (() => void) | undefined {
    if (!supportsReactions(runner.info())) {
      return undefined
    }
    const channel = this.channel(runner, this.#records.conversationOf(runner.id) ?? 1)
    return () => {
      channel.dispose()
      this.#channels.delete(runner)
    }
  }

  channel(runner: Runner, n: number): ReactionChannel {
    let channel = this.#channels.get(runner)
    if (!channel) {
      channel = new ReactionChannel(this.#records, this.#presence, runner, n, this.#onError)
      this.#channels.set(runner, channel)
    }
    return channel
  }
}

class ReactionChannel {
  readonly limits = new ReactionLimits()
  #listeners = new Set<Listener>()
  #state?: StoredReactions
  #targets?: Targets
  #runner: Runner
  #records: SessionRecords
  #presence: Presence
  #n: number
  #id: string
  #unsubscribe: () => void
  #pending?: ReturnType<typeof setTimeout>
  #snapshot?: ReactionsFrame
  #loading?: ReturnType<SessionRecords['get']>

  constructor(records: SessionRecords, presence: Presence, runner: Runner, n: number, onError: (error: unknown) => void) {
    this.#runner = runner
    this.#records = records
    this.#presence = presence
    this.#n = n
    this.#id = runner.id
    this.#unsubscribe = runner.subscribe((event) => {
      const changed = this.#targets?.add(event)
      if (event.type === 'conversation_reset') {
        void this.#retire().catch(onError)
      } else if (changed && this.#state && this.#snapshot && this.#snapshot.items.length < this.#state.items.length) {
        this.#publish(this.#state)
      }
    }, runner.info().lastSeq)
  }

  #index(): Targets {
    if (!this.#targets) {
      const targets = new Targets()
      const stop = this.#runner.subscribe((event) => targets.add(event), 0)
      stop()
      this.#targets = targets
    }
    return this.#targets
  }

  async #retire(): Promise<void> {
    const record = await this.#records.transact(this.#id, (current) => {
      if (!current || current.conversation !== this.#n || current.closedAt !== undefined || current.cut) {
        return undefined
      }
      const state = readState(current.reactions, this.#n)
      if (!state.items.length) {
        return undefined
      }
      return { ...current, reactions: { n: this.#n, revision: state.revision + 1, items: [] } }
    })
    if (this.#targets && record?.conversation === this.#n && record.closedAt === undefined) {
      this.#publish(readState(record.reactions, this.#n))
    }
  }

  dispose(): void {
    clearTimeout(this.#pending)
    this.#listeners.clear()
    this.#unsubscribe()
  }

  subscribe(send: Listener, onFailure: () => void): () => void {
    this.#listeners.add(send)
    if (this.#snapshot) {
      if (!this.#pending) {
        send(this.#snapshot)
      }
    } else {
      this.#loading ??= this.#records.get(this.#id).finally(() => {
        this.#loading = undefined
      })
      void this.#loading
        .then((record) => {
          if (!this.#snapshot && this.#listeners.has(send) && record?.conversation === this.#n && record.closedAt === undefined) {
            this.#publish(readState(record.reactions, this.#n))
          }
        })
        .catch(() => {
          if (this.#listeners.has(send)) {
            onFailure()
          }
        })
    }
    return () => this.#listeners.delete(send)
  }

  async set(request: SetReactionRequest, author: MessageAuthor, guard: () => void): Promise<ReactionsFrame> {
    const record = await this.#records.transact(this.#id, (current) => {
      guard()
      if (!current || current.conversation !== this.#n || current.closedAt !== undefined || current.cut || !this.#index().has(request)) {
        fail(409, 'reaction target unavailable')
      }
      const state = readState(current.reactions, this.#n)
      const reactions = changeReactions(state, request, author)
      return state === reactions ? undefined : { ...current, reactions }
    })
    return this.#publish(readState(record?.reactions, this.#n))
  }

  #publish(state: StoredReactions): ReactionsFrame {
    const previous = this.#snapshot
    const snapshot = project(this.#presence, this.#index(), state)
    if (previous && previous.revision === snapshot.revision && previous.items.length === snapshot.items.length) {
      return previous
    }
    this.#state = state
    this.#snapshot = snapshot
    if (!this.#pending && this.#listeners.size) {
      this.#pending = setTimeout(
        () => {
          this.#pending = undefined
          for (const send of this.#listeners) {
            send(this.#snapshot!)
          }
        },
        previous ? 100 : 0,
      )
      this.#pending.unref()
    }
    return snapshot
  }
}
