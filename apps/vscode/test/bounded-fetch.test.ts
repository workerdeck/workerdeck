import { afterEach, describe, expect, it, vi } from 'vitest'
import { boundedFetch, READ_TIMEOUT_MS } from '../src/bounded-fetch.ts'

const seen: Array<RequestInit | undefined> = []

afterEach(() => {
  seen.length = 0
  vi.unstubAllGlobals()
})

function stub(): void {
  vi.stubGlobal('fetch', (_input: unknown, init?: RequestInit) => {
    seen.push(init)
    return Promise.resolve(new Response('{}'))
  })
}

describe('boundedFetch', () => {
  it('gives a read a deadline', async () => {
    stub()
    await boundedFetch('http://gw/v1/sessions')
    expect(seen[0]?.signal).toBeInstanceOf(AbortSignal)
  })

  it('leaves a write without one', async () => {
    stub()
    await boundedFetch('http://gw/v1/sessions', { method: 'POST', body: '{}' })
    expect(seen[0]?.signal).toBeUndefined()
  })

  it('still honours the caller’s own abort on a read', async () => {
    stub()
    const caller = new AbortController()
    await boundedFetch('http://gw/v1/sessions', { signal: caller.signal })
    caller.abort()
    expect(seen[0]?.signal?.aborted).toBe(true)
  })

  it('turns a hanging read into a rejection once the deadline passes', async () => {
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    vi.stubGlobal('fetch', (_input: unknown, init?: RequestInit) => {
      return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
    })
    const read = boundedFetch('http://gw/v1/sessions')
    deadline.abort()
    await expect(read).rejects.toThrow('aborted')
    expect(timeout).toHaveBeenCalledWith(READ_TIMEOUT_MS)
    timeout.mockRestore()
  })
})
