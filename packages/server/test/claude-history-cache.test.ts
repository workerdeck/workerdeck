import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GoalStatus, HistoryFn } from '@workerdeck/core'
import { createClaudeHistoryCache, type ClaudeHistoryCacheOptions } from '../src/services/claude-history-cache.ts'

const dirs: string[] = []
const ID = '7b6eb84c-d3dc-43ac-a3f7-22887ee9cdbc'

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

type Messages = Awaited<ReturnType<HistoryFn>>

function message(uuid: string, text: string): Messages[number] {
  return { type: 'user', uuid, session_id: ID, parent_tool_use_id: null, message: { role: 'user', content: text } } as Messages[number]
}

function setup(overrides: Partial<ClaudeHistoryCacheOptions> = {}) {
  const configDir = temp('wd-hc-config-')
  const cacheDir = join(temp('wd-hc-state-'), 'history-cache')
  const transcript = join(configDir, 'projects', '-work-app', `${ID}.jsonl`)
  mkdirSync(join(configDir, 'projects', '-work-app'), { recursive: true })
  writeFileSync(transcript, '{"type":"user"}\n')
  let messages: Messages = [message('a', 'hello'), message('b', 'image ' + 'x'.repeat(5000))]
  const read = vi.fn<HistoryFn>(async () => structuredClone(messages))
  const goals: GoalStatus[] = [{ met: false, sentinel: true, condition: 'ship it' }]
  const tailGoals = vi.fn(async (_path: string) => structuredClone(goals))
  const options = { dir: cacheDir, read, tailGoals, sdkVersion: '1.0.0', ...overrides }
  const cache = createClaudeHistoryCache(options)
  return {
    cache,
    options,
    configDir,
    cacheDir,
    transcript,
    read,
    tailGoals,
    setMessages: (next: Messages) => (messages = next),
    rebuild: (extra: Partial<ClaudeHistoryCacheOptions> = {}) => createClaudeHistoryCache({ ...options, ...extra }),
  }
}

describe('claude history cache', () => {
  it('serves an unchanged transcript from the cache, deep-equal to the SDK read', async () => {
    const t = setup()
    const first = await t.cache.history(t.configDir)(ID, { dir: '/work/app' })
    await t.cache.settled()
    const fresh = t.rebuild()
    const second = await fresh.history(t.configDir)(ID, { dir: '/work/app' })
    expect(t.read).toHaveBeenCalledTimes(1)
    expect(second).toEqual(first)
    const mode = statSync(join(t.cacheDir, `${ID}.messages.json`)).mode & 0o777
    expect(mode).toBe(0o600)
  })

  it('reads the SDK again and rewrites when the transcript grows or its mtime moves', async () => {
    const t = setup()
    const history = t.cache.history(t.configDir)
    await history(ID, { dir: '/work/app' })
    await t.cache.settled()
    appendFileSync(t.transcript, '{"type":"assistant"}\n')
    t.setMessages([message('a', 'hello'), message('c', 'later')])
    expect(await history(ID, { dir: '/work/app' })).toHaveLength(2)
    await t.cache.settled()
    expect(t.read).toHaveBeenCalledTimes(2)
    const past = new Date(Date.now() - 60_000)
    utimesSync(t.transcript, past, past)
    await history(ID, { dir: '/work/app' })
    await t.cache.settled()
    expect(t.read).toHaveBeenCalledTimes(3)
    expect((await t.rebuild().history(t.configDir)(ID, { dir: '/work/app' }))[1]?.uuid).toBe('c')
    expect(t.read).toHaveBeenCalledTimes(3)
  })

  it('misses on another SDK version or another project dir', async () => {
    const t = setup()
    await t.cache.history(t.configDir)(ID, { dir: '/work/app' })
    await t.cache.settled()
    await t.rebuild({ sdkVersion: '1.0.1' }).history(t.configDir)(ID, { dir: '/work/app' })
    expect(t.read).toHaveBeenCalledTimes(2)
    await t.rebuild().history(t.configDir)(ID, { dir: '/elsewhere' })
    expect(t.read).toHaveBeenCalledTimes(3)
  })

  it('falls back to the SDK on a corrupt or foreign-format cache file, never failing the read', async () => {
    const t = setup()
    await t.cache.history(t.configDir)(ID, { dir: '/work/app' })
    await t.cache.settled()
    const file = join(t.cacheDir, `${ID}.messages.json`)
    writeFileSync(file, '{"v":1,"messages":[{"trunc')
    expect(await t.rebuild().history(t.configDir)(ID, { dir: '/work/app' })).toHaveLength(2)
    writeFileSync(file, JSON.stringify({ v: 99, messages: [] }))
    expect(await t.rebuild().history(t.configDir)(ID, { dir: '/work/app' })).toHaveLength(2)
    expect(t.read).toHaveBeenCalledTimes(3)
  })

  it('never caches an empty read or a session whose transcript is not found', async () => {
    const t = setup()
    t.setMessages([])
    await t.cache.history(t.configDir)(ID, { dir: '/work/app' })
    await t.cache.history(t.configDir)('ffffffff-0000-0000-0000-000000000000', { dir: '/work/app' })
    await t.cache.settled()
    expect(readdirSync(join(t.cacheDir, '..'))).toEqual([])
    expect(t.read).toHaveBeenCalledTimes(2)
  })

  it("misses through the reader it is handed, a profile's child read, and caches what that returns", async () => {
    const t = setup()
    const own = vi.fn<HistoryFn>(async () => [message('p', 'from the profile')])
    expect((await t.cache.history(t.configDir, own)(ID, { dir: '/work/app' }))[0]?.uuid).toBe('p')
    await t.cache.settled()
    expect((await t.rebuild().history(t.configDir, own)(ID, { dir: '/work/app' }))[0]?.uuid).toBe('p')
    expect(own).toHaveBeenCalledTimes(1)
    expect(t.read).not.toHaveBeenCalled()
  })

  it('caches goal statuses under the same transcript key', async () => {
    const t = setup()
    const first = await t.cache.goalStatuses(ID, { configDir: t.configDir })
    await t.cache.settled()
    expect(await t.rebuild().goalStatuses(ID, { configDir: t.configDir })).toEqual(first)
    expect(t.tailGoals).toHaveBeenCalledTimes(1)
    appendFileSync(t.transcript, '{"type":"attachment"}\n')
    await t.rebuild().goalStatuses(ID, { configDir: t.configDir })
    expect(t.tailGoals).toHaveBeenCalledTimes(2)
    expect(await t.cache.goalStatuses('ffffffff-0000-0000-0000-000000000000', { configDir: t.configDir })).toBeUndefined()
  })

  it('skips an entry over the per-entry cap and evicts the oldest past the total cap', async () => {
    const big = setup({ maxEntryBytes: 1000 })
    await big.cache.history(big.configDir)(ID, { dir: '/work/app' })
    await big.cache.settled()
    expect(readdirSync(join(big.cacheDir, '..'))).toEqual([])

    const t = setup({ maxTotalBytes: 8000 })
    await t.cache.history(t.configDir)(ID, { dir: '/work/app' })
    await t.cache.settled()
    const old = new Date(Date.now() - 3_600_000)
    utimesSync(join(t.cacheDir, `${ID}.messages.json`), old, old)
    const other = '11111111-2222-3333-4444-555555555555'
    writeFileSync(join(t.configDir, 'projects', '-work-app', `${other}.jsonl`), '{}\n')
    await t.cache.history(t.configDir)(other, { dir: '/work/app' })
    await t.cache.settled()
    expect(readdirSync(t.cacheDir)).toEqual([`${other}.messages.json`])
  })
})
