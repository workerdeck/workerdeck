import type { HostSearchEvent, HostSearchRequest } from '@workerdeck/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useHostSearch, type UseHostSearchOptions } from '../src/hooks/use-host-search.ts'
import { renderHook } from './hook-runner.ts'

const DONE: HostSearchEvent = { type: 'done', files: 1, matches: 1, truncated: false }

function hit(path: string): HostSearchEvent {
  const match = { line: 0, column: 0, endLine: 0, endColumn: 1, text: 'x' }
  return { type: 'file', path, relative: 'a.ts', lines: [{ line: 0, start: 0, text: 'x', matches: [match] }] }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function setup(events: HostSearchEvent[], over: Partial<UseHostSearchOptions> = {}) {
  const runs: { request: HostSearchRequest; signal: AbortSignal }[] = []
  const options: UseHostSearchOptions = {
    root: '/repo',
    rootKey: 'file:///repo',
    initialQuery: { query: 'x' },
    run: async function* (request, signal) {
      runs.push({ request, signal })
      yield* events
    },
    ...over,
  }
  return { runs, options, hook: renderHook(() => useHostSearch(options)) }
}

describe('useHostSearch', () => {
  it('drops the old results at once and searches again when the folder changes', async () => {
    const { runs, options, hook } = setup([hit('/repo/a.ts'), DONE])
    await vi.advanceTimersByTimeAsync(300)
    expect(hook.current.counts.matches).toBe(1)
    options.root = '/trees/feat'
    options.rootKey = 'file:///trees/feat'
    hook.rerender()
    expect(hook.current.state.files).toEqual([])
    await vi.advanceTimersByTimeAsync(300)
    expect(runs.map((run) => run.request.path)).toEqual(['/repo', '/trees/feat'])
    expect(hook.current.counts.matches).toBe(1)
  })

  it('treats the same path on another gateway as another folder', async () => {
    const { runs, options, hook } = setup([hit('/repo/a.ts'), DONE])
    await vi.advanceTimersByTimeAsync(300)
    options.rootKey = 'workerdeck://mini/repo'
    hook.rerender()
    expect(hook.current.state.files).toEqual([])
    await vi.advanceTimersByTimeAsync(300)
    expect(runs).toHaveLength(2)
  })

  it('clears without searching when search on type is off', async () => {
    const { runs, options, hook } = setup([hit('/repo/a.ts'), DONE], { searchOnType: false })
    hook.current.search()
    await vi.advanceTimersByTimeAsync(0)
    expect(hook.current.counts.matches).toBe(1)
    options.rootKey = 'workerdeck://mini/repo'
    hook.rerender()
    await vi.advanceTimersByTimeAsync(1000)
    expect(hook.current.state).toMatchObject({ status: 'idle', files: [] })
    expect(runs).toHaveLength(1)
  })

  it('reports a stream that ends without a verdict', async () => {
    const { hook } = setup([hit('/repo/a.ts')])
    await vi.advanceTimersByTimeAsync(300)
    expect(hook.current.state).toMatchObject({ status: 'error', error: 'The search ended early.' })
  })
})
