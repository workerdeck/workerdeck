import { describe, expect, it } from 'vitest'
import type { Person, SessionInfo, SessionRow } from '@workerdeck/protocol'
import { cardViewers, peopleOf } from '../src/lib/viewers.ts'

function person(key: string, name = key.toUpperCase()): Person {
  return { key, name, hue: 120 }
}

function info(viewers?: Person[], viewerSelfKey?: string): SessionInfo {
  return {
    id: 's',
    status: 'idle',
    cwd: '/srv',
    createdAt: 0,
    lastSeq: 0,
    pendingPermissionCount: 0,
    ...(viewers ? { viewers } : {}),
    ...(viewerSelfKey ? { viewerSelfKey } : {}),
  }
}

function row(hostId: string, viewers?: Person[], viewerSelfKey?: string, remote = false): SessionRow {
  return {
    hostId,
    hostName: hostId,
    local: true,
    adapter: 'claude',
    state: 'idle',
    info: info(viewers, viewerSelfKey),
    unseen: 0,
    ...(remote ? { remote: { gatewayId: 'g', gateway: 'G', online: true } } : {}),
  } as SessionRow
}

describe('cardViewers', () => {
  it('leaves the own face off, keeps two and counts the rest', () => {
    expect(cardViewers(info([person('me'), person('a'), person('b'), person('c')], 'me'))).toEqual({
      faces: [person('a'), person('b')],
      more: 1,
    })
  })

  it('draws nothing for a row without viewers or with only yourself', () => {
    expect(cardViewers(info())).toEqual({ faces: [], more: 0 })
    expect(cardViewers(info([person('me')], 'me'))).toEqual({ faces: [], more: 0 })
  })
})

describe('peopleOf', () => {
  it('unions by host and key, drops each host own key and skips guest rows', () => {
    const rows = [
      row('laptop', [person('me'), person('a')], 'me'),
      row('laptop', [person('a'), person('b')], 'me'),
      row('mini', [person('a', 'Ann'), person('me')], 'me'),
      row('desk', [person('z')], undefined, true),
    ]
    expect(peopleOf(rows).map((p) => `${p.hostId}:${p.key}`)).toEqual(['laptop:a', 'mini:a', 'laptop:b'])
  })
})
