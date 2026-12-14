import { describe, expect, it } from 'vitest'
import type { AgentRef, SessionInfo, SessionRow } from '@workerdeck/protocol'
import { UNPAIRED_GATEWAYS, dropZone, joinDrop, memberDrop, teamDropRefusal, teamMoveLead, type MeshLinks } from '../src/lib/team-drop.ts'

function row(id: string, agent?: Partial<AgentRef>, over: Partial<SessionRow> = {}): SessionRow {
  const info = {
    id,
    status: 'idle',
    cwd: '/w',
    createdAt: 1,
    lastActivityAt: 1,
    numTurns: 0,
    pendingPermissionCount: 0,
    ...(agent ? { agent: { id: `a-${id}`, name: id, ...agent } } : {}),
  } as SessionInfo
  return { hostId: 'mac', hostName: 'Mac', local: true, adapter: 'claude', state: 'idle', unseen: 0, info, ...over }
}

describe('dropZone', () => {
  it('splits a card into an edge, a middle and an edge', () => {
    expect(dropZone(2, 40)).toBe('before')
    expect(dropZone(20, 40)).toBe('join')
    expect(dropZone(38, 40)).toBe('after')
    expect(dropZone(5, 0)).toBe('join')
  })
})

describe('teamDropRefusal', () => {
  it('mirrors the gateway rules, with its wording', () => {
    const atlas = row('atlas', { leads: true })
    expect(teamDropRefusal(row('pip', {}), atlas)).toBeUndefined()
    expect(teamDropRefusal(row('plain'), atlas)).toBe('only an agent can join a team')
    expect(teamDropRefusal(atlas, atlas)).toBe('an agent cannot lead its own team')
    expect(teamDropRefusal(row('pip', {}), row('juno', { lead: 'a-atlas' }))).toBe('juno is a member of a team; teams are one level deep')
    expect(teamDropRefusal(atlas, row('orbit', {}))).toBe('atlas leads a team; teams are one level deep')
    expect(teamDropRefusal(row('pip', {}), row('plain'))).toBe('only an agent can lead a team')
  })

  it('lets a drop cross to a gateway the gateway of the mover is paired with, while the link is up', () => {
    const far = row('far', {}, { hostId: 'desk', hostName: 'Desk', gatewayId: 'gw-desk' })
    const pip = row('pip', {})
    const links =
      (state: ReturnType<MeshLinks>): MeshLinks =>
      (hostId, gatewayId) =>
        hostId === 'mac' && gatewayId === 'gw-desk' ? state : undefined
    expect(teamDropRefusal(pip, far)).toBe(UNPAIRED_GATEWAYS)
    expect(joinDrop(pip, far, links(undefined))).toBe(UNPAIRED_GATEWAYS)
    expect(teamDropRefusal(pip, { ...far, gatewayId: undefined }, links('online'))).toBe(UNPAIRED_GATEWAYS)
    expect(teamDropRefusal(pip, far, links('offline'))).toBe('Desk is not connected')
    expect(teamDropRefusal(pip, far, links('connecting'))).toBe('Desk is not connected')
    expect(teamDropRefusal(pip, far, links('online'))).toBeUndefined()
    const move = joinDrop(pip, far, links('online'))
    expect(move).toMatchObject({ row: pip, lead: far, order: 0 })
    expect(teamMoveLead(move as never)).toBe('gw-desk:a-far')
  })

  it('joins a lead a paired gateway reported while that gateway is online, and never moves a remote row', () => {
    const online = { gateway: 'Desk', online: true }
    const lead = row('gw-desk:far', { id: 'gw-desk:a-far', name: 'far' }, { gatewayId: 'gw-desk', remote: online })
    const pip = row('pip', {})
    expect(teamDropRefusal(pip, lead)).toBeUndefined()
    expect(teamMoveLead({ row: pip, lead })).toBe('gw-desk:a-far')
    expect(teamDropRefusal(pip, { ...lead, remote: { gateway: 'Desk', online: false } })).toBe('Desk is offline')
    expect(teamDropRefusal(pip, { ...lead, remote: { gateway: 'Desk', online: false, unpaired: true } })).toBe('Desk is unavailable')
    const visitor = row('gw-desk:vera', { id: 'gw-desk:a-vera', name: 'vera' }, { gatewayId: 'gw-desk', remote: online })
    expect(teamDropRefusal(visitor, row('atlas', { leads: true }))).toBe('vera runs on Desk; move it from there')
  })

  it('names the lead by its own id on one gateway, and by nothing on a leave', () => {
    const atlas = row('atlas', { leads: true })
    expect(teamMoveLead({ row: row('pip', {}), lead: atlas })).toBe('a-atlas')
    expect(teamMoveLead({ row: row('pip', {}), lead: null })).toBeNull()
    expect(teamMoveLead({ row: row('pip', {}), lead: row('plain') })).toBeUndefined()
  })

  it('leaves a remote member out of the renumbering', () => {
    const vera = row('gw-desk:vera', { id: 'gw-desk:a-vera', lead: 'a-atlas' }, { remote: { gateway: 'Desk', online: true } })
    const juno = row('juno', { lead: 'a-atlas' })
    const atlas = row('atlas', { leads: true }, { members: [vera, juno] })
    expect(joinDrop(row('pip', {}), atlas)).toMatchObject({ order: 2, siblings: [{ row: juno, order: 1 }] })
  })
})

describe('joining and reordering', () => {
  const juno = row('juno', { lead: 'a-atlas' })
  const rook = row('rook', { lead: 'a-atlas' })
  const atlas = row('atlas', { leads: true }, { members: [juno, rook] })

  it('joins at the end of the team, numbering the others densely', () => {
    expect(joinDrop(row('pip', {}), atlas)).toEqual({
      row: expect.objectContaining({ hostId: 'mac' }),
      lead: atlas,
      order: 2,
      siblings: [
        { row: juno, order: 0 },
        { row: rook, order: 1 },
      ],
    })
  })

  it('places a drop beside the member it lands on, and only renumbers members whose order changes', () => {
    const ordered = row(
      'atlas',
      { leads: true },
      { members: [row('juno', { lead: 'a-atlas', order: 0 }), row('rook', { lead: 'a-atlas', order: 1 })] },
    )
    const [j, r] = ordered.members!
    expect(memberDrop(row('pip', {}), ordered, r!, 'before')).toMatchObject({ order: 1, siblings: [{ row: r, order: 2 }] })
    expect(memberDrop(row('pip', {}), ordered, r!, 'after')).not.toHaveProperty('siblings')
    expect(memberDrop(r!, ordered, j!, 'before')).toMatchObject({ row: r, order: 0, siblings: [{ row: j, order: 1 }] })
  })

  it('refuses a lead dropped among another team', () => {
    expect(memberDrop(row('orbit', { leads: true }), atlas, juno, 'after')).toBe('orbit leads a team; teams are one level deep')
  })
})
