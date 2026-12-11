import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMissing, writeJsonAtomicSync } from '../lib/atomic-file.ts'
import { isGatewayId, readGatewayName } from './identity.ts'

export type MeshPair = { gatewayId: string; name: string; url?: string; secret: string; pairedAt: number }

export type MeshPairStore = {
  list(): MeshPair[]
  get(gatewayId: string): MeshPair | undefined
  put(pair: MeshPair): void
  delete(gatewayId: string): boolean
  verify(gatewayId: string, secret: string): MeshPair | undefined
}

export function mintPairSecret(): string {
  return randomBytes(32).toString('base64url')
}

export function createMemoryMeshPairStore(seed: MeshPair[] = []): MeshPairStore {
  return pairStore(new Map(seed.map((pair) => [pair.gatewayId, pair])), () => {})
}

// `mesh.json` (0600) is read once; every change rewrites it whole. A corrupt file stops the gateway instead of being
// overwritten, so a bad edit never silently unpairs the mesh.
export function createFileMeshPairStore(stateDir: string): MeshPairStore {
  const path = join(stateDir, 'mesh.json')
  let text: string | undefined
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    if (!isMissing(error)) {
      throw error
    }
  }
  const pairs = new Map<string, MeshPair>()
  if (text !== undefined) {
    const parsed = JSON.parse(text) as { pairs?: unknown }
    if (!Array.isArray(parsed.pairs)) {
      throw new Error(`${path} has no pairs list; fix or remove it`)
    }
    for (const entry of parsed.pairs) {
      const pair = readPair(entry)
      if (!pair) {
        throw new Error(`${path} holds a pair it cannot read; fix or remove it`)
      }
      pairs.set(pair.gatewayId, pair)
    }
  }
  return pairStore(pairs, (all) => writeJsonAtomicSync(path, { pairs: all }, { indent: 2, trailingNewline: true }))
}

function pairStore(pairs: Map<string, MeshPair>, persist: (all: MeshPair[]) => void): MeshPairStore {
  const save = () => persist([...pairs.values()])
  return {
    list: () => [...pairs.values()],
    get: (gatewayId) => pairs.get(gatewayId),
    put: (pair) => {
      pairs.set(pair.gatewayId, pair)
      save()
    },
    delete: (gatewayId) => {
      if (!pairs.delete(gatewayId)) {
        return false
      }
      save()
      return true
    },
    verify: (gatewayId, secret) => {
      const pair = pairs.get(gatewayId)
      if (!pair) {
        return undefined
      }
      const want = Buffer.from(pair.secret)
      const got = Buffer.from(secret)
      return want.length === got.length && timingSafeEqual(want, got) ? pair : undefined
    },
  }
}

function readPair(value: unknown): MeshPair | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined
  }
  const entry = value as Record<string, unknown>
  const name = readGatewayName(entry.name)
  if (!isGatewayId(entry.gatewayId) || name === undefined || typeof entry.secret !== 'string' || entry.secret.length < 32) {
    return undefined
  }
  if (entry.url !== undefined && typeof entry.url !== 'string') {
    return undefined
  }
  return {
    gatewayId: entry.gatewayId,
    name,
    ...(typeof entry.url === 'string' ? { url: entry.url } : {}),
    secret: entry.secret,
    pairedAt: typeof entry.pairedAt === 'number' ? entry.pairedAt : 0,
  }
}
