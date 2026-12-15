import type { Runner } from '@workerdeck/core'
import type { MessageOrigin, SessionEvent, SessionStatus } from '@workerdeck/protocol'
import type { SessionRecord, SessionRecords } from './session-records.ts'

type Trigger = 'turn' | 'input' | 'handOver'

const handOvers = new WeakSet<MessageOrigin>()

// echoUser retains the exact origin even when the engine defers its echo until after backfill.
export function handOverOrigin(origin: MessageOrigin): MessageOrigin {
  handOvers.add(origin)
  return origin
}

export class FreshTurns {
  readonly #records: SessionRecords
  readonly #onError: (error: unknown) => void

  constructor(records: SessionRecords, onError: (error: unknown) => void) {
    this.#records = records
    this.#onError = onError
  }

  watch(runner: Runner): () => void {
    const info = runner.info()
    const n = info.conversation ?? this.#records.conversationOf(runner.id)
    let status: SessionStatus = info.status
    return runner.subscribe((event) => {
      let trigger: Trigger
      if (event.type === 'status_changed') {
        const started = event.status === 'running' && (event.fresh === true || (status !== 'running' && status !== 'awaiting_approval'))
        status = event.status
        if (!started) {
          return
        }
        trigger = 'turn'
      } else if (event.type === 'user_message' && isInput(event)) {
        trigger = event.origin && handOvers.has(event.origin) ? 'handOver' : 'input'
      } else {
        return
      }
      if (this.#records.freshOf(runner.id)) {
        this.#records.transact(runner.id, (current) => advance(current, n, trigger)).catch(this.#onError)
      }
    }, info.lastSeq)
  }
}

function isInput(event: Extract<SessionEvent, { type: 'user_message' }>): boolean {
  if (event.replay || event.synthetic || event.shell || event.parentToolUseId != null) {
    return false
  }
  const { content } = event.message
  return typeof content === 'string' || content.some((block) => block.type === 'text' || block.type === 'image')
}

function advance(current: SessionRecord | null, n: number | undefined, trigger: Trigger): SessionRecord | undefined {
  const fresh = current?.fresh
  if (!current || current.conversation !== n || fresh?.n !== n) {
    return undefined
  }
  if (fresh.kickoff && trigger === (fresh.handOver ? 'handOver' : 'input')) {
    return { ...current, fresh: { n, awaitingInput: true } }
  }
  const ends = fresh.handOver || fresh.awaitingInput ? trigger === 'input' : !fresh.kickoff && trigger === 'turn'
  if (!ends) {
    return undefined
  }
  const { fresh: _ran, ...rest } = current
  return rest
}
