// One attach of a session panel, measured from the attach call. `chars` is the decoded text of every frame: the socket's
// permessage-deflate is invisible to a page, so the wire bytes are smaller.
export type AttachTiming = {
  sessionId: string
  conversation?: number
  // A held transcript (the in-memory cache or the panel's own state) painted before the socket opened.
  seeded: boolean
  afterSeq: number
  replayedEvents: number
  openMs?: number
  attachedMs: number
  revealMs: number
  // The replay hold gave up before the last event arrived.
  timedOut: boolean
  frames: number
  chars: number
}

export type AttachTimingListener = (timing: AttachTiming) => void

const listeners = new Set<AttachTimingListener>()

export function subscribeAttachTiming(listener: AttachTimingListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function attachTimingWanted(): boolean {
  return listeners.size > 0
}

export function reportAttachTiming(timing: AttachTiming): void {
  for (const listener of listeners) {
    listener(timing)
  }
}

export function attachClock(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now()
}

type TimingLog = { __wdAttachTimings?: AttachTiming[] }

// The diagnostics switch both clients expose: each attach goes to the console and to `globalThis.__wdAttachTimings`
// (the last 100), where a browser driver reads them back.
export function enableAttachTimingLog(): () => void {
  const log = globalThis as TimingLog
  log.__wdAttachTimings ??= []
  return subscribeAttachTiming((timing) => {
    const held = log.__wdAttachTimings!
    held.push(timing)
    held.splice(0, Math.max(0, held.length - 100))
    console.info(
      `[workerdeck] attach ${timing.sessionId}: reveal ${Math.round(timing.revealMs)} ms (open ${Math.round(timing.openMs ?? -1)}, attached ${Math.round(timing.attachedMs)}), ${timing.replayedEvents} events, ${timing.frames} frames, ${(timing.chars / 1024).toFixed(1)} KiB${timing.seeded ? ', seeded' : ''}${timing.timedOut ? ', hold timed out' : ''}`,
    )
  })
}
