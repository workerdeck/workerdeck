import { describe, expect, it } from 'vitest'
import type { MeshRow, SessionInfo } from '@workerdeck/protocol'
import { remoteLeadsFor, sessionActions } from '../src/session-menu.ts'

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

describe('sessionActions', () => {
  it('offers Keep agent on a temporary member only', () => {
    const info = (temporary?: true): SessionInfo => ({
      id: 's-scout',
      status: 'idle',
      cwd: '/srv',
      pendingPermissionCount: 0,
      createdAt: 0,
      lastSeq: 0,
      agent: { id: 'a-scout', name: 'scout', lead: 'a-orbit', ...(temporary ? { temporary } : {}) },
    })
    expect(sessionActions(info(true), { hasLeads: false })).toContain('keepAgent')
    expect(sessionActions(info(), { hasLeads: false })).not.toContain('keepAgent')
  })
})
