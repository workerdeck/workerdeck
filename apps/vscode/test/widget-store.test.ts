import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkerDeckClient } from '@workerdeck/client'
import type { WidgetSummary } from '@workerdeck/protocol'
import type { WidgetCall } from '@workerdeck/ui'
import { WidgetStore } from '../webview/widget-store.ts'

const T = 1_000_000
let listed: WidgetSummary[]
let checked: string[]
let store: WidgetStore

function widget(id: string, createdAt: number, version = 1, title = 'Chart'): WidgetSummary {
  return { id, version, title, createdAt, height: 90 }
}

function call(callId: string, more: Partial<WidgetCall> = {}): WidgetCall {
  return { callId, title: 'Chart', running: true, ts: T, ...more }
}

beforeEach(() => {
  vi.useFakeTimers({ now: T })
  listed = []
  checked = []
  const client = { listWidgets: vi.fn(async () => ({ widgets: listed })) } as unknown as WorkerDeckClient
  store = new WidgetStore(client, 's', (id) => checked.push(id))
})
afterEach(() => vi.useRealTimers())

describe('WidgetStore', () => {
  it('finds the widget of a running call, but never an older one with its title', async () => {
    listed = [widget('old', T - 500), widget('later', T + 86_400_000)]
    const running = call('a')
    store.setCalls([running])
    await vi.advanceTimersByTimeAsync(300)
    expect(store.placeOf(running)).toBeUndefined()
    listed = [widget('new', T + 200), ...listed]
    await vi.advanceTimersByTimeAsync(300)
    expect(store.placeOf(running)).toEqual({ id: 'new', version: 1 })
    expect(store.heightOf(running)).toBe(90)
    expect(checked).toEqual(['new'])
    listed = [widget('second', T + 300), ...listed]
    await vi.advanceTimersByTimeAsync(300)
    expect(store.placeOf(running)).toBeUndefined()
  })

  it('waits for the result where two calls could be meant', async () => {
    listed = [widget('x', T + 1), widget('y', T)]
    const calls = [call('a'), call('b')]
    store.setCalls(calls)
    await vi.advanceTimersByTimeAsync(300)
    expect(calls.map((one) => store.placeOf(one))).toEqual([undefined, undefined])
  })

  it('checks a running update without anything mounted, and stops asking in time', async () => {
    const first = call('a', { running: false, id: 'w', version: 1 })
    listed = [widget('w', T - 5, 1)]
    store.setCalls([first, call('b', { id: 'w' })])
    await vi.advanceTimersByTimeAsync(300)
    expect(checked).toEqual([])
    listed = [widget('w', T - 5, 2)]
    await vi.advanceTimersByTimeAsync(300)
    expect(checked).toEqual(['w'])
    expect(store.placeOf(first)).toEqual({ id: 'w', version: 2 })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(vi.getTimerCount()).toBe(0)
  })
})
