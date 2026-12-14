import type { AttachedFrame, SessionEvent, SessionInfo } from '@workerdeck/protocol'
import { describe, expect, it } from 'vitest'
import { watchActivity, watchFreshAllows, type LiveSource } from '../src/lib/live-watch.ts'

type Listener = (payload: never) => void

function source(everConnected = false) {
  const listeners = new Map<string, Set<Listener>>()
  const on = (kind: string, listener: Listener) => {
    const set = listeners.get(kind) ?? new Set()
    listeners.set(kind, set.add(listener))
    return () => set.delete(listener)
  }
  const emit = (kind: string, payload: unknown) => listeners.get(kind)?.forEach((listener) => listener(payload as never))
  return {
    live: { on, everConnected } as unknown as LiveSource,
    attach: (session: Partial<SessionInfo>) => emit('attached', { type: 'attached', session, replayingFrom: 0 } as AttachedFrame),
    event: (event: Record<string, unknown>) => emit('event', event as unknown as SessionEvent),
    count: (kind: string) => listeners.get(kind)?.size ?? 0,
  }
}

function session(patch: Partial<SessionInfo>): SessionInfo {
  return { status: 'running', pendingPermissionCount: 0, lastSeq: 0, ...patch } as SessionInfo
}

const author = { name: 'Ada', login: 'ada' }

function requested(seq: number, id: string, toolUseId: string) {
  return { type: 'permission_requested', seq, request: { id, toolUseId, toolName: 'Bash', input: {} } }
}

function resolved(seq: number, requestId: string, behavior: 'allow' | 'deny' = 'allow', signed = true) {
  return { type: 'permission_resolved', seq, requestId, behavior, resolvedBy: 'client', ...(signed ? { author } : {}) }
}

describe('watchFreshAllows', () => {
  function watch(everConnected = false, attached?: SessionInfo, pending: Record<string, string> = {}) {
    const wire = source(everConnected)
    const fresh: string[] = []
    const stop = watchFreshAllows(
      wire.live,
      attached,
      (id) => pending[id],
      (toolUseId) => fresh.push(toolUseId),
    )
    return { ...wire, fresh, stop }
  }

  it('never marks an approval that replays on the first attach', () => {
    const wire = watch()
    wire.attach(session({ lastSeq: 4 }))
    wire.event(requested(1, 'r1', 't1'))
    wire.event(resolved(2, 'r1'))
    wire.event(requested(3, 'r2', 't2'))
    wire.event(resolved(4, 'r2'))
    expect(wire.fresh).toEqual([])
  })

  it('never marks one before any attach frame', () => {
    const wire = watch()
    wire.event(requested(1, 'r1', 't1'))
    wire.event(resolved(2, 'r1'))
    expect(wire.fresh).toEqual([])
  })

  it('never marks one a reconnect replays', () => {
    const wire = watch()
    wire.attach(session({ lastSeq: 2 }))
    wire.event(requested(3, 'r1', 't1'))
    wire.attach(session({ lastSeq: 6 }))
    wire.event(resolved(5, 'r1'))
    expect(wire.fresh).toEqual([])
  })

  it('marks a live allow, asked before or after the attach', () => {
    const wire = watch()
    wire.attach(session({ lastSeq: 2 }))
    wire.event(requested(2, 'r1', 't1'))
    wire.event(resolved(3, 'r1'))
    wire.event(requested(4, 'r2', 't2'))
    wire.event(resolved(5, 'r2'))
    expect(wire.fresh).toEqual(['t1', 't2'])
  })

  it('finds the tool call of a request it never saw asked', () => {
    const wire = watch(false, undefined, { r9: 't9' })
    wire.attach(session({ lastSeq: 2 }))
    wire.event(resolved(3, 'r9'))
    wire.event(resolved(4, 'unknown'))
    expect(wire.fresh).toEqual(['t9'])
  })

  it('marks a live allow on a source that attached before the watch began', () => {
    const wire = watch(true, session({ lastSeq: 4 }), { r1: 't1' })
    wire.event(resolved(4, 'r0'))
    wire.event(resolved(5, 'r1'))
    wire.event(requested(6, 'r2', 't2'))
    wire.event(resolved(7, 'r2'))
    expect(wire.fresh).toEqual(['t1', 't2'])
  })

  it('does not trust a held session before the source ever connected', () => {
    const wire = watch(false, session({ lastSeq: 4 }), { r1: 't1' })
    wire.event(resolved(5, 'r1'))
    expect(wire.fresh).toEqual([])
  })

  it('never marks a live denial, or an answer nobody signed', () => {
    const wire = watch()
    wire.attach(session({ lastSeq: 0 }))
    wire.event(requested(1, 'r1', 't1'))
    wire.event(resolved(2, 'r1', 'deny'))
    wire.event(requested(3, 'r2', 't2'))
    wire.event(resolved(4, 'r2', 'allow', false))
    expect(wire.fresh).toEqual([])
  })

  it('stops listening', () => {
    const wire = watch()
    wire.stop()
    expect(wire.count('event') + wire.count('attached')).toBe(0)
  })
})

describe('watchActivity', () => {
  function watch(everConnected = false, attached?: SessionInfo) {
    const wire = source(everConnected)
    const seen: unknown[] = []
    watchActivity(wire.live, attached, (activity) => seen.push(activity))
    return { ...wire, seen }
  }

  const reading = { text: 'Reading a.ts', since: 5 }

  it('seeds from the attach frame in the listener and reports none as null', () => {
    const wire = watch()
    expect(wire.seen).toEqual([])
    wire.attach(session({ lastSeq: 3, activity: reading }))
    wire.attach(session({ lastSeq: 9 }))
    expect(wire.seen).toEqual([reading, null])
  })

  it('folds the event right after the attach frame, and nothing the replay carries', () => {
    const wire = watch()
    wire.attach(session({ lastSeq: 3, activity: reading }))
    wire.event({ type: 'status_changed', seq: 3, status: 'idle' })
    expect(wire.seen).toEqual([reading])
    wire.event({ type: 'status_changed', seq: 4, status: 'idle' })
    expect(wire.seen).toEqual([reading, null])
  })

  it('drops events before any attach frame', () => {
    const wire = watch()
    wire.event({ type: 'status_changed', seq: 4, status: 'idle' })
    expect(wire.seen).toEqual([])
  })

  it('seeds from the session of a source that already attached', () => {
    const wire = watch(true, session({ lastSeq: 3, activity: reading }))
    expect(wire.seen).toEqual([reading])
    wire.event({ type: 'status_changed', seq: 4, status: 'idle' })
    expect(wire.seen).toEqual([reading, null])
  })

  it('does not trust a held session before the source ever connected', () => {
    const wire = watch(false, session({ lastSeq: 3, activity: reading }))
    wire.event({ type: 'status_changed', seq: 4, status: 'idle' })
    expect(wire.seen).toEqual([])
  })
})
