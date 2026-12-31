import { beforeEach, describe, expect, it } from 'vitest'
import { WidgetBuilds } from '../src/widget-builds.ts'

let dropped: string[]
let gone: Set<string>
let builds: WidgetBuilds<string>

function later<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  dropped = []
  gone = new Set()
  builds = new WidgetBuilds(
    2,
    (value) => !gone.has(value),
    (value) => dropped.push(value),
  )
})

describe('WidgetBuilds', () => {
  it.each([
    ['in order', ['v1', 'v2']],
    ['newest first', ['v2', 'v1']],
  ])('keeps two versions built at once until the old one is released (%s)', async (_name, order) => {
    const pending: Record<string, ReturnType<typeof later<string>>> = { v1: later(), v2: later() }
    const first = builds.hold('w', 1, () => pending.v1!.promise)
    const second = builds.hold('w', 2, () => pending.v2!.promise)
    for (const name of order) {
      pending[name]!.resolve(name)
      await new Promise((resolve) => setTimeout(resolve))
    }
    const [one, two] = await Promise.all([first, second])
    expect(dropped).toEqual([])
    one.release()
    one.release()
    expect(dropped).toEqual(['v1'])
    two.release()
    expect(dropped).toEqual(['v1'])
  })

  it('shares one build and drops it after the last holder', async () => {
    const made = later<string>()
    const holds = [builds.hold('w', 1, () => made.promise), builds.hold('w', 1, () => Promise.reject(new Error('twice')))]
    made.resolve('v1')
    const [a, b] = await Promise.all(holds)
    ;(await builds.hold('w', 2, async () => 'v2')).release()
    a!.release()
    expect(dropped).toEqual([])
    b!.release()
    expect(dropped).toEqual(['v1'])
  })

  it('drops the oldest over the limit, and a build whose files are gone', async () => {
    for (const name of ['a', 'b', 'c']) {
      ;(await builds.hold(name, 1, async () => name)).release()
    }
    expect(dropped).toEqual(['a'])
    gone.add('c')
    const again = await builds.hold('c', 1, async () => 'c2')
    expect([again.value, dropped]).toEqual(['c2', ['a', 'c']])
  })

  it('tries again after a failure', async () => {
    await expect(builds.hold('w', 1, () => Promise.reject(new Error('offline')))).rejects.toThrow('offline')
    expect((await builds.hold('w', 1, async () => 'v1')).value).toBe('v1')
  })
})
