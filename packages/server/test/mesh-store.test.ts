import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isGatewayId, loadGatewayIdentity, mintGatewayId, renameGateway } from '../src/mesh/identity.ts'
import { createFileMeshPairStore, mintPairSecret } from '../src/mesh/pairs.ts'
import { meshAllows } from '../src/mesh/policy.ts'

const dirs: string[] = []
function stateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wd-mesh-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('gateway identity', () => {
  it('mints an id once and keeps it, seeding from a given id', () => {
    expect(isGatewayId(mintGatewayId())).toBe(true)
    const dir = stateDir()
    const first = loadGatewayIdentity(dir)
    expect(loadGatewayIdentity(dir, { gatewayId: 'other' })).toEqual(first)
    expect(statSync(join(dir, 'gateway.json')).mode & 0o777).toBe(0o600)
    const seeded = loadGatewayIdentity(stateDir(), { gatewayId: 'sw-toby-macbook', name: 'Laptop' })
    expect(seeded).toEqual({ gatewayId: 'sw-toby-macbook', name: 'Laptop' })
  })

  it('renames without touching the id and refuses a corrupt file', () => {
    const dir = stateDir()
    const identity = loadGatewayIdentity(dir)
    renameGateway(dir, identity, 'Mini')
    expect(loadGatewayIdentity(dir)).toEqual({ gatewayId: identity.gatewayId, name: 'Mini' })
    writeFileSync(join(dir, 'gateway.json'), '{"gatewayId":"Not Valid"}')
    expect(() => loadGatewayIdentity(dir)).toThrow(/fix or remove it/)
  })
})

describe('mesh pair store', () => {
  it('keeps pairs across a reload, verifies only the pair secret, and deletes', () => {
    const dir = stateDir()
    const secret = mintPairSecret()
    createFileMeshPairStore(dir).put({ gatewayId: 'mini', name: 'Mini', url: 'https://mini.ts.net', secret, pairedAt: 1 })
    expect(statSync(join(dir, 'mesh.json')).mode & 0o777).toBe(0o600)
    const store = createFileMeshPairStore(dir)
    expect(store.list()).toHaveLength(1)
    expect(store.verify('mini', secret)?.name).toBe('Mini')
    expect(store.verify('mini', mintPairSecret())).toBeUndefined()
    expect(store.verify('other', secret)).toBeUndefined()
    expect(store.delete('mini')).toBe(true)
    expect(createFileMeshPairStore(dir).list()).toEqual([])
  })

  it('changes nothing in memory when a write fails, so a retry can still persist it', () => {
    const dir = stateDir()
    const secret = mintPairSecret()
    const store = createFileMeshPairStore(dir)
    store.put({ gatewayId: 'mini', name: 'Mini', secret, pairedAt: 1 })
    chmodSync(dir, 0o500)
    try {
      expect(() => store.delete('mini')).toThrow()
      expect(store.verify('mini', secret)?.name).toBe('Mini')
      expect(() => store.put({ gatewayId: 'pi', name: 'Pi', secret: mintPairSecret(), pairedAt: 2 })).toThrow()
      expect(store.get('pi')).toBeUndefined()
    } finally {
      chmodSync(dir, 0o700)
    }
    expect(store.delete('mini')).toBe(true)
    expect(createFileMeshPairStore(dir).list()).toEqual([])
  })

  it('refuses a corrupt file instead of overwriting it', () => {
    const dir = stateDir()
    writeFileSync(join(dir, 'mesh.json'), '{"pairs":[{"gatewayId":"mini"}]}')
    expect(() => createFileMeshPairStore(dir)).toThrow(/fix or remove it/)
    expect(readFileSync(join(dir, 'mesh.json'), 'utf8')).toContain('"mini"')
  })
})

describe('mesh policy', () => {
  it('lets teammates through and otherwise needs both sides exposed, full for a send', () => {
    expect(meshAllows('send', undefined, undefined, true)).toBe(true)
    expect(meshAllows('peek', 'peek', 'full', false)).toBe(true)
    expect(meshAllows('peek', undefined, 'full', false)).toBe(false)
    expect(meshAllows('send', 'full', 'peek', false)).toBe(false)
    expect(meshAllows('send', 'full', 'full', false)).toBe(true)
  })
})
