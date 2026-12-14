import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { isMissing, writeJsonAtomicSync } from '../lib/atomic-file.ts'

export type GatewayIdentity = { gatewayId: string; name: string }

const GATEWAY_ID = /^[a-z0-9-]{1,40}$/
const NAME_MAX = 64
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'

export function isGatewayId(value: unknown): value is string {
  return typeof value === 'string' && GATEWAY_ID.test(value)
}

export function mintGatewayId(): string {
  return [...randomBytes(10)].map((byte) => BASE32[byte % 32]).join('')
}

export function readGatewayName(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const name = value.trim()
  return name.length > 0 && name.length <= NAME_MAX ? name : undefined
}

export function defaultGatewayName(): string {
  return readGatewayName(hostname().replace(/\.local$/, '')) ?? 'gateway'
}

// Minted once and kept: a durable address names the id, never the display name. A corrupt file stops the gateway
// rather than minting a second identity its pairs would not recognise.
export function loadGatewayIdentity(stateDir: string, seed: { gatewayId?: string; name?: string } = {}): GatewayIdentity {
  const path = identityPath(stateDir)
  let text: string | undefined
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    if (!isMissing(error)) {
      throw error
    }
  }
  if (text !== undefined) {
    const parsed = JSON.parse(text) as Partial<GatewayIdentity>
    const name = readGatewayName(parsed.name)
    if (!isGatewayId(parsed.gatewayId) || name === undefined) {
      throw new Error(`${path} does not hold a gateway id and name; fix or remove it`)
    }
    return { gatewayId: parsed.gatewayId, name }
  }
  const identity = {
    gatewayId: isGatewayId(seed.gatewayId) ? seed.gatewayId : mintGatewayId(),
    name: readGatewayName(seed.name) ?? defaultGatewayName(),
  }
  writeJsonAtomicSync(path, identity, { indent: 2, trailingNewline: true })
  return identity
}

export function renameGateway(stateDir: string, identity: GatewayIdentity, name: string): GatewayIdentity {
  const next = { ...identity, name }
  writeJsonAtomicSync(identityPath(stateDir), next, { indent: 2, trailingNewline: true })
  return next
}

function identityPath(stateDir: string): string {
  return join(stateDir, 'gateway.json')
}
