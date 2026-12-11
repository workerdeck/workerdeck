import { describe, expect, it } from 'vitest'
import { ConfigError, parseArgs, resolveInstanceConfig } from '../src/config.ts'

describe('a config that still carries the removed relay', () => {
  it('refuses to start and says what replaced it', () => {
    const loaded = { path: '/x/workerdeck.config.mjs', options: { relay: { url: 'ws://relay:7777' } } as never }
    expect(() => resolveInstanceConfig(parseArgs([]), loaded, {})).toThrow(ConfigError)
    expect(() => resolveInstanceConfig(parseArgs([]), loaded, {})).toThrow(/\/x\/workerdeck.config.mjs: `relay`: the relay was removed in WorkerDeck 5.0/)
  })
})
