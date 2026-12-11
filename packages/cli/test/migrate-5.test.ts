import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { migrateStateTo5 } from '../src/lib/migrate-5.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function state(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wd-migrate5-'))
  dirs.push(dir)
  mkdirSync(join(dir, 'sessions'))
  const agents = [
    { id: 'z', name: 'Zigby', schema: 1, owner: 'tobias', sharing: 'shared', config: {}, remoteMembers: [{ agent: 'mini:1', name: 'ZB-Mini' }], roster: { epoch: 'e' } },
    { id: 'w', name: 'WD-Work', schema: 1, owner: 'tobias', lead: 'z', order: 0, config: {} },
    { id: 'b', name: 'BOX-Mini', schema: 1, owner: 'operator', lead: 'sw-toby-macbook:abc', order: 2, remoteLead: { name: 'Box' }, config: {} },
  ]
  writeFileSync(join(dir, 'agents.json'), JSON.stringify(agents))
  writeFileSync(join(dir, 'sessions', 'z.json'), JSON.stringify({ version: 1, record: { id: 'z', conversation: 1, owner: 'tobias', identity: { agent: { id: 'z', name: 'Zigby', schema: 1, owner: 'tobias', lead: 'gw:x', remoteLead: { name: 'X' } } } } }))
  writeFileSync(join(dir, 'profiles.json'), JSON.stringify([{ name: 'default', owner: 'tobias', defaults: { model: 'm', sharing: 'shared' } }]))
  return dir
}

function read(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown
}

describe('migrateStateTo5', () => {
  it('backs up, drops owners, sharing and cross-gateway links, bumps versions, and runs once', () => {
    const dir = state()
    const result = migrateStateTo5(dir)!
    expect(result).toMatchObject({ agents: 3, records: 1, shared: ['Zigby'] })
    expect(result.droppedLinks).toEqual(['ZB-Mini from Zigby', 'BOX-Mini from its lead on another gateway'])
    expect(existsSync(join(result.backup, 'agents.json')) && existsSync(join(result.backup, 'sessions', 'z.json'))).toBe(true)
    expect(read(join(dir, 'agents.json'))).toEqual([
      { id: 'z', name: 'Zigby', schema: 2, config: {} },
      { id: 'w', name: 'WD-Work', schema: 2, lead: 'z', order: 0, config: {} },
      { id: 'b', name: 'BOX-Mini', schema: 2, config: {} },
    ])
    expect(read(join(dir, 'sessions', 'z.json'))).toEqual({ version: 2, record: { id: 'z', conversation: 1, identity: { agent: { id: 'z', name: 'Zigby', schema: 2 } } } })
    expect(read(join(dir, 'profiles.json'))).toEqual([{ name: 'default', defaults: { model: 'm' } }])
    expect(migrateStateTo5(dir)).toBeUndefined()
  })

  it('finishes a migration a crash cut short, profiles included', () => {
    const dir = state()
    migrateStateTo5(dir)
    writeFileSync(join(dir, 'profiles.json'), JSON.stringify([{ name: 'default', owner: 'tobias' }]))
    const again = migrateStateTo5(dir)!
    expect(again).toMatchObject({ agents: 0, records: 0 })
    expect(again.backup).toMatch(/backup-5\.0-\d+-1$/)
    expect(read(join(dir, 'profiles.json'))).toEqual([{ name: 'default' }])
  })

  it('skips a record file that does not parse and never reuses a backup directory', () => {
    const dir = state()
    writeFileSync(join(dir, 'sessions', 'broken.json'), '{"version":1,"rec')
    mkdirSync(join(dir, 'backup-5.0'))
    mkdirSync(join(dir, 'backup-5.0-7-1'))
    const result = migrateStateTo5(dir, 7)!
    expect(result.backup).toMatch(/backup-5\.0-7-2$/)
    expect(readFileSync(join(dir, 'sessions', 'broken.json'), 'utf8')).toBe('{"version":1,"rec')
  })

  it('clears exposure on every converted agent, so a dropped member is not left visible', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wd-migrate5-'))
    dirs.push(dir)
    const agents = [
      { id: 'a', name: 'A', schema: 1, lead: 'gw:b', exposure: 'full', config: {} },
      { id: 'c', name: 'C', schema: 1, lead: 'a', order: 1, exposure: 'peek', config: {} },
    ]
    writeFileSync(join(dir, 'agents.json'), JSON.stringify(agents))
    migrateStateTo5(dir)
    expect(read(join(dir, 'agents.json'))).toEqual([
      { id: 'a', name: 'A', schema: 2, config: {} },
      { id: 'c', name: 'C', schema: 2, lead: 'a', order: 1, config: {} },
    ])
  })

  it('leaves a corrupt agents or profiles file untouched and still migrates the rest', () => {
    const dir = state()
    writeFileSync(join(dir, 'profiles.json'), '{')
    const result = migrateStateTo5(dir)!
    expect(result.agents).toBe(3)
    expect(readFileSync(join(dir, 'profiles.json'), 'utf8')).toBe('{')
    expect(readFileSync(join(result.backup, 'profiles.json'), 'utf8')).toBe('{')
    writeFileSync(join(dir, 'agents.json'), '{')
    expect(migrateStateTo5(dir)).toBeUndefined()
  })

  it('reports the links of a pending identity with no index row and of a pending join', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wd-migrate5-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'sessions'))
    writeFileSync(join(dir, 'agents.json'), JSON.stringify([{ id: 'j', name: 'J', schema: 1, lead: 'l', order: 0, pendingJoin: { op: 'o', lead: 'gw:x', at: 1 }, config: {} }]))
    writeFileSync(join(dir, 'sessions', 'p.json'), JSON.stringify({ version: 1, record: { id: 'p', identity: { agent: { id: 'p', name: 'P', schema: 1, lead: 'gw:b' } } } }))
    const result = migrateStateTo5(dir)!
    expect(result.droppedLinks).toEqual(['J from its lead on another gateway', 'P from its lead on another gateway'])
    expect(read(join(dir, 'agents.json'))).toEqual([{ id: 'j', name: 'J', schema: 2, lead: 'l', order: 0, config: {} }])
  })

  it('leaves an empty state dir alone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wd-migrate5-'))
    dirs.push(dir)
    expect(migrateStateTo5(dir)).toBeUndefined()
  })
})
