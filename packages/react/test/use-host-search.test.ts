import type { HostSearchEvent, HostSearchRequest } from '@workerdeck/protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useHostSearch, type UseHostSearchOptions } from '../src/hooks/use-host-search.ts'
import { HostSearchStopped } from '../src/lib/host-search.ts'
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

  it('never pairs the new folder with the old results, not even for one render', async () => {
    const { options } = setup([])
    const seen: [string | undefined, number][] = []
    options.run = async function* () {
      yield hit('/repo/a.ts')
      yield DONE
    }
    const hook = renderHook(() => {
      const result = useHostSearch(options)
      seen.push([options.rootKey, result.state.files.length])
      return result
    })
    await vi.advanceTimersByTimeAsync(300)
    options.rootKey = 'workerdeck://mini/repo'
    hook.rerender()
    expect(seen.filter(([key]) => key === 'workerdeck://mini/repo').map(([, files]) => files)).not.toContain(1)
    expect(seen).toContainEqual(['file:///repo', 1])
  })

  it('keeps the query the results came from while the field is edited', async () => {
    const { hook } = setup([hit('/repo/a.ts'), DONE], { initialQuery: { query: 'foo(\\d+)', isRegex: true } })
    await vi.advanceTimersByTimeAsync(300)
    hook.current.setQuery({ query: 'foo\\d+', matchCase: true })
    expect(hook.current.query.query).toBe('foo\\d+')
    expect(hook.current.state).toMatchObject({ status: 'done', query: { query: 'foo(\\d+)', isRegex: true, matchCase: false } })
    await vi.advanceTimersByTimeAsync(300)
    expect(hook.current.state.query).toMatchObject({ query: 'foo\\d+', matchCase: true })
  })

  it('repeats a stopped search once per time the folder is named again', async () => {
    let runs = 0
    const { options, hook } = setup([], {
      rootVersion: 1,
      run: async function* () {
        runs++
        yield hit('/repo/a.ts')
        if (runs < 3) {
          throw new HostSearchStopped()
        }
        yield DONE
      },
    })
    await vi.advanceTimersByTimeAsync(2000)
    expect([runs, hook.current.state.status]).toEqual([1, 'stopped'])
    options.rootVersion = 2
    hook.rerender()
    await vi.advanceTimersByTimeAsync(2000)
    expect([runs, hook.current.state.status]).toEqual([2, 'stopped'])
    options.rootVersion = 3
    hook.rerender()
    await vi.advanceTimersByTimeAsync(2000)
    expect([runs, hook.current.state.status]).toEqual([3, 'done'])
  })

  it('reports a stream that ends without a verdict', async () => {
    const { hook } = setup([hit('/repo/a.ts')])
    await vi.advanceTimersByTimeAsync(300)
    expect(hook.current.state).toMatchObject({ status: 'error', error: 'The search ended early.' })
  })
})
