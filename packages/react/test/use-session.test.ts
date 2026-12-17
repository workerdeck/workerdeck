import { describe, expect, it, vi } from 'vitest'
import { WorkerDeckError, type WorkerDeckClient } from '@workerdeck/client'
import type { SessionEvent, SessionEventBody, ShellInfo } from '@workerdeck/protocol'
import { REPLAY_BATCH_IDLE_MS, useClaudeSession, type UseClaudeSessionResult } from '../src/hooks/use-session.ts'
import type { ShellItem } from '../src/lib/transcript.ts'
import { renderHook } from './hook-runner.ts'
import { subscribeAttachTiming, type AttachTiming } from '../src/lib/attach-timing.ts'

type Listener = (payload: unknown) => void

class FakeHandle {
  readonly listeners = new Map<string, Set<Listener>>()
  readonly sent: string[] = []
  on(name: string, listener: Listener): () => void {
    const set = this.listeners.get(name) ?? new Set()
    set.add(listener)
    this.listeners.set(name, set)
    return () => set.delete(listener)
  }
  emit(name: string, payload: unknown): void {
    for (const listener of this.listeners.get(name) ?? []) {
      listener(payload)
    }
  }
  send(text: string): void {
    this.sent.push(text)
  }
  detach(): void {}
  get received() {
    return { frames: 4, chars: 1234 }
  }
}

let seq = 0
function ev(body: SessionEventBody): SessionEvent {
  return { ...body, seq: ++seq, ts: 0 } as SessionEvent
}

function shellInfo(): ShellInfo {
  return {
    id: 'sh_1',
    sessionId: 's1',
    ordinal: 1,
    command: 'ls',
    label: 'ls',
    cwd: '/tmp',
    owner: 'user',
    status: 'running',
    startedAt: 1,
    bytes: 1,
    cols: 80,
    rows: 24,
  }
}

function fakeClient(overrides: Partial<Record<'getShell' | 'shellOutput', (...args: unknown[]) => Promise<unknown>>> = {}) {
  const handles: FakeHandle[] = []
  const client = {
    identityKey: `fake-${Math.random()}`,
    attach: () => {
      const handle = new FakeHandle()
      handles.push(handle)
      return handle
    },
    listProfiles: async () => ({ profiles: [] }),
    ...overrides,
  }
  return { client: client as unknown as WorkerDeckClient, handles }
}

function streamDelta(text: string): SessionEvent {
  return ev({
    type: 'stream_delta',
    event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
    parentToolUseId: null,
    uuid: `d${seq}`,
  })
}

function shellEvent(): SessionEvent {
  return ev({
    type: 'user_message',
    message: { role: 'user', content: '<local-command-stdout>$ ls\nfile</local-command-stdout>' },
    parentToolUseId: null,
    synthetic: true,
    uuid: 'shell-row',
    shell: shellInfo(),
  })
}

function shellRow(result: UseClaudeSessionResult): ShellItem {
  return result.state.items.find((item): item is ShellItem => item.kind === 'shell')!
}

const ACTIONS = [
  'send',
  'approve',
  'deny',
  'interrupt',
  'clearContext',
  'runShell',
  'setPermissionMode',
  'setModel',
  'closeSession',
] as const

function attached(lastSeq: number, replayingFrom = 0) {
  return { type: 'attached', protocolVersion: 1, replayingFrom, session: { id: 's1', status: 'idle', createdAt: 1, lastSeq } }
}

describe('useClaudeSession', () => {
  it('folds a replay into one render when it reaches the seq the attach named', () => {
    const { client, handles } = fakeClient()
    const hook = renderHook(() => useClaudeSession(client, 's1', { cacheTranscript: false }))
    const events = [streamDelta('a'), streamDelta('b'), streamDelta('c')]
    handles[0]!.emit('attached', attached(events.at(-1)!.seq))
    expect(hook.current.replaying).toBe(true)
    const renders = hook.renders
    handles[0]!.emit('event', events[0])
    handles[0]!.emit('event', events[1])
    expect(hook.renders).toBe(renders)
    handles[0]!.emit('event', events[2])
    expect(hook.renders - renders).toBeLessThanOrEqual(2)
    expect(hook.current.replaying).toBe(false)
    expect(hook.current.state.lastSeq).toBe(events[2]!.seq)
    handles[0]!.emit('event', streamDelta('live'))
    expect(hook.current.state.lastSeq).toBe(seq)
    hook.unmount()
  })

  it('flushes a replay that stops short of its target after a quiet moment', () => {
    vi.useFakeTimers()
    try {
      const { client, handles } = fakeClient()
      const hook = renderHook(() => useClaudeSession(client, 's1', { cacheTranscript: false }))
      const first = streamDelta('a')
      handles[0]!.emit('attached', attached(first.seq + 5, 0))
      handles[0]!.emit('event', first)
      expect(hook.current.state.lastSeq).toBe(0)
      vi.advanceTimersByTime(REPLAY_BATCH_IDLE_MS)
      expect(hook.current.state.lastSeq).toBe(first.seq)
      hook.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps every action identity stable across streamed events', () => {
    const { client, handles } = fakeClient()
    const hook = renderHook(() => useClaudeSession(client, 's1', { cacheTranscript: false }))
    const before = hook.current
    handles[0]!.emit('event', streamDelta('Hel'))
    handles[0]!.emit('event', streamDelta('lo'))
    const after = hook.current
    expect(after.state).not.toBe(before.state)
    for (const name of ACTIONS) {
      expect(after[name], name).toBe(before[name])
    }
    after.send('hi')
    expect(handles[0]!.sent).toEqual(['hi'])
    hook.unmount()
  })

  it('marks a shell row missing only on a 404, and retries verification after a transient failure', async () => {
    const getShell = vi
      .fn<(...args: unknown[]) => Promise<unknown>>()
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockRejectedValueOnce(new WorkerDeckError('boom', 503))
      .mockResolvedValueOnce({ ...shellInfo(), status: 'exited' })
    const { client, handles } = fakeClient({ getShell })
    const hook = renderHook(() => useClaudeSession(client, 's1', { cacheTranscript: false }))
    handles[0]!.emit('event', shellEvent())

    expect(await hook.current.verifyShell('sh_1')).toBe(false)
    expect(shellRow(hook.current).missing).toBeUndefined()
    expect(await hook.current.verifyShell('sh_1')).toBe(false)
    expect(shellRow(hook.current).missing).toBeUndefined()
    expect(await hook.current.verifyShell('sh_1')).toBe(true)
    expect(shellRow(hook.current).shell.status).toBe('exited')
    expect(await hook.current.verifyShell('sh_1')).toBe(false)
    expect(getShell).toHaveBeenCalledTimes(3)
    hook.unmount()
  })

  it('does not re-ask a shell the gateway reported gone', async () => {
    const getShell = vi.fn<(...args: unknown[]) => Promise<unknown>>().mockRejectedValue(new WorkerDeckError('no such shell', 404))
    const { client, handles } = fakeClient({ getShell })
    const hook = renderHook(() => useClaudeSession(client, 's1', { cacheTranscript: false }))
    handles[0]!.emit('event', shellEvent())

    await hook.current.verifyShell('sh_1')
    expect(shellRow(hook.current).missing).toBe(true)
    await hook.current.verifyShell('sh_1')
    expect(getShell).toHaveBeenCalledTimes(1)
    hook.unmount()
  })

  it('leaves the row intact when loading output fails for a reason other than 404', async () => {
    const shellOutput = vi
      .fn<(...args: unknown[]) => Promise<unknown>>()
      .mockRejectedValueOnce(new WorkerDeckError('overloaded', 500))
      .mockRejectedValueOnce(new WorkerDeckError('gone', 404))
    const { client, handles } = fakeClient({ shellOutput })
    const hook = renderHook(() => useClaudeSession(client, 's1', { cacheTranscript: false }))
    handles[0]!.emit('event', shellEvent())

    expect(await hook.current.loadShellOutput('sh_1')).toBe(false)
    expect(shellRow(hook.current).missing).toBeUndefined()
    expect(await hook.current.loadShellOutput('sh_1')).toBe(false)
    expect(shellRow(hook.current).missing).toBe(true)
    hook.unmount()
  })

  it('reports one attach timing once the replay has revealed, and none without a listener', () => {
    const reports: AttachTiming[] = []
    const { client, handles } = fakeClient()
    renderHook(() => useClaudeSession(client, 's1', { cacheTranscript: false }))
    handles[0]!.emit('attached', attached(1))
    handles[0]!.emit('event', streamDelta('quiet'))
    expect(reports).toEqual([])

    const off = subscribeAttachTiming((timing) => reports.push(timing))
    try {
      const second = fakeClient()
      renderHook(() => useClaudeSession(second.client, 's1', { cacheTranscript: false }))
      const handle = second.handles[0]!
      handle.emit('connectionChange', true)
      const events = [streamDelta('a'), streamDelta('b')]
      handle.emit('attached', attached(events.at(-1)!.seq, events[0]!.seq - 1))
      handle.emit('event', events[0])
      expect(reports).toEqual([])
      handle.emit('event', events[1])
      expect(reports).toHaveLength(1)
      expect(reports[0]).toMatchObject({ sessionId: 's1', seeded: false, replayedEvents: 2, timedOut: false, frames: 4, chars: 1234 })
      expect(reports[0]!.revealMs).toBeGreaterThanOrEqual(reports[0]!.attachedMs)
      handle.emit('attached', attached(events.at(-1)!.seq, events.at(-1)!.seq))
      handle.emit('event', streamDelta('live'))
      expect(reports).toHaveLength(1)
    } finally {
      off()
    }
  })
})
