import { afterEach, expect, it, vi } from 'vitest'
import type { SessionHandle } from '@workerdeck/client'
import { usePresence } from '../src/hooks/use-presence.ts'
import { renderHook } from './hook-runner.ts'

afterEach(() => {
  vi.useRealTimers()
})

function fixture() {
  vi.useFakeTimers()
  const listeners = new Map<string, (payload?: unknown) => void>()
  const fake = {
    presenceKey: 'me' as string | undefined,
    canReact: false,
    reactions: undefined as { items: unknown[] } | undefined,
    setReaction: vi.fn(),
    setViewing: vi.fn(),
    typing: vi.fn(),
    on(name: string, fn: (payload?: unknown) => void) {
      listeners.set(name, fn)
      return () => listeners.delete(name)
    },
  }
  const handle = fake as unknown as SessionHandle
  let focused: boolean | undefined = true
  const hook = renderHook(() => usePresence(handle, focused))
  return {
    fake,
    hook,
    listeners,
    focus(value: boolean | undefined) {
      focused = value
      hook.rerender()
    },
  }
}

it('sends only bounded lengths, cancels a trailing edit on submit and stops on blur', () => {
  const { fake, hook, listeners, focus } = fixture()
  expect(fake.setViewing).toHaveBeenCalledExactlyOnceWith(true)
  hook.current.draftChanged(5000)
  hook.current.draftChanged(10)
  hook.current.draftChanged(9)
  expect(fake.typing).toHaveBeenCalledExactlyOnceWith(4096)
  vi.advanceTimersByTime(3000)
  expect(fake.typing).toHaveBeenLastCalledWith(9)
  hook.current.draftChanged(8)
  listeners.get('promptSent')!()
  vi.advanceTimersByTime(12000)
  expect(fake.typing.mock.calls).toEqual([[4096], [9], [0]])
  expect(fake.setViewing).toHaveBeenCalledTimes(2)
  focus(false)
  hook.current.draftChanged(3)
  expect(fake.typing).toHaveBeenCalledTimes(3)
  expect(fake.setViewing).toHaveBeenLastCalledWith(false)
  focus(undefined)
  expect(listeners.size).toBe(0)
  hook.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('clears the roster and cancels drafts on terminal events without a socket close', () => {
  const { fake, hook, listeners } = fixture()
  listeners.get('presence')!({ viewers: [{ key: 'you' }], typing: [] })
  hook.current.draftChanged(1)
  hook.current.draftChanged(2)
  fake.presenceKey = undefined
  listeners.get('presenceEnded')!()
  vi.advanceTimersByTime(15000)
  expect(hook.current.viewers).toEqual([])
  expect(fake.typing.mock.calls).toEqual([[1]])
  hook.unmount()
})
it('allows hidden viewers to react when offered and displays read-only past marks', async () => {
  const { fake, hook, listeners, focus } = fixture()
  focus(false)
  expect(hook.current.setReaction).toBeUndefined()
  fake.canReact = true
  listeners.get('attached')!()
  const change = { kind: 'user', id: 'u', emoji: 'laugh', present: true } as const
  await hook.current.setReaction!(change)
  expect(fake.setReaction).toHaveBeenCalledExactlyOnceWith(change)
  fake.reactions = { items: [{ id: 'u' }] }
  listeners.get('reactions')!()
  expect(hook.current.reactions).toEqual(fake.reactions.items)
  fake.canReact = false
  fake.presenceKey = undefined
  listeners.get('attached')!()
  expect(hook.current.reactions).toEqual(fake.reactions.items)
  expect(hook.current.setReaction).toBeUndefined()
  focus(undefined)
  expect(hook.current.reactions).toEqual([])
  hook.unmount()
})
it('expires samples locally and reconnects with fresh focus and no stale typing', () => {
  const { fake, hook, listeners } = fixture()
  listeners.get('presence')!({ viewers: [{ key: 'you' }], typing: [{ key: 'you', length: 12, ttlMs: 123 }] })
  expect(hook.current.typing).toHaveLength(1)
  vi.advanceTimersByTime(123)
  expect(hook.current.typing).toEqual([])
  expect(hook.current.viewers).toHaveLength(1)
  hook.current.draftChanged(3)
  hook.current.draftChanged(4)
  fake.presenceKey = undefined
  listeners.get('connectionChange')!(false)
  expect(hook.current.viewers).toEqual([])
  fake.presenceKey = 'new'
  listeners.get('attached')!()
  vi.advanceTimersByTime(4000)
  expect(fake.setViewing).toHaveBeenLastCalledWith(true)
  expect(fake.typing.mock.calls).toEqual([[3]])
  hook.unmount()
  expect(vi.getTimerCount()).toBe(0)
})
