import type { HostSearchEvent, HostSearchRequest } from '@workerdeck/protocol'
import { HostSearchStopped } from '@workerdeck/react'
import type { Bridge } from '../bridge.ts'

let nextRun = 1

export async function* runOverBridge(
  bridge: Bridge,
  root: string,
  request: HostSearchRequest,
  signal: AbortSignal,
): AsyncGenerator<HostSearchEvent> {
  const id = nextRun++
  const queue: HostSearchEvent[] = []
  let ended = false
  let failure: string | undefined
  let stopped = false
  let wake: (() => void) | undefined
  const off = bridge.onHostMessage((msg) => {
    if (msg.kind !== 'wd-search-events' || msg.id !== id) {
      return
    }
    queue.push(...msg.events)
    if (msg.end) {
      ended = true
      failure = msg.failure
      stopped = msg.stopped === true
    }
    wake?.()
  })
  const abort = () => {
    bridge.post({ kind: 'wd-search-cancel', id })
    ended = true
    wake?.()
  }
  signal.addEventListener('abort', abort, { once: true })
  bridge.post({ kind: 'wd-search-run', id, root, request })
  try {
    while (true) {
      while (queue.length > 0) {
        yield queue.shift()!
      }
      if (ended) {
        break
      }
      await new Promise<void>((resolve) => {
        wake = resolve
      })
      wake = undefined
    }
    if (stopped && !signal.aborted) {
      throw new HostSearchStopped()
    }
    if (failure && !signal.aborted) {
      throw new Error(failure)
    }
  } finally {
    off()
    signal.removeEventListener('abort', abort)
  }
}
