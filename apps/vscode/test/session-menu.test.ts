import { describe, expect, it } from 'vitest'
import type { MeshRow } from '@workerdeck/protocol'
import { remoteLeadsFor } from '../src/session-menu.ts'

function row(name: string, over: Partial<MeshRow> = {}, lead?: string): MeshRow {
  return {
    gatewayId: 'desk',
    gateway: 'Desk',
    online: true,
    session: { id: `desk:s-${name}`, status: 'idle', cwd: '/srv', pendingPermissionCount: 0 },
    agent: { id: `desk:a-${name}`, name, ...(lead ? { lead } : {}) },
    ...over,
  }
}

describe('remoteLeadsFor', () => {
  it('offers the online top-level agents of paired gateways, and nothing without a mesh', () => {
    const rows = [row('orbit'), row('fern', {}, 'desk:a-orbit'), row('ines', { online: false }), row('plain', { agent: undefined })]
    expect(remoteLeadsFor(rows).map((r) => r.agent?.name)).toEqual(['orbit'])
    expect(remoteLeadsFor(undefined)).toEqual([])
  })
})
