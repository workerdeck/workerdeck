import type { Runner } from '@workerdeck/core'
import type { SessionStatus } from '@workerdeck/protocol'
import type { SessionRecord, SessionRecords } from './session-records.ts'

export class FreshTurns {
  readonly #records: SessionRecords
  readonly #onError: (error: unknown) => void

  constructor(records: SessionRecords, onError: (error: unknown) => void) {
    this.#records = records
    this.#onError = onError
  }

  watch(runner: Runner): () => void {
    let status: SessionStatus = runner.info().status
    return runner.subscribe((event) => {
      if (event.type !== 'status_changed') {
        return
      }
      const started = event.status === 'running' && (event.fresh === true || (status !== 'running' && status !== 'awaiting_approval'))
      status = event.status
      if (started && this.#records.freshOf(runner.id)) {
        this.#records.transact(runner.id, turnStarted).catch(this.#onError)
      }
    }, runner.info().lastSeq)
  }
}

function turnStarted(current: SessionRecord | null): SessionRecord | undefined {
  const fresh = current?.fresh
  if (!current || fresh?.n !== current.conversation) {
    return undefined
  }
  if (fresh.kickoff) {
    return { ...current, fresh: { n: fresh.n } }
  }
  const { fresh: _ran, ...rest } = current
  return rest
}
