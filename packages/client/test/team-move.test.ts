import { describe, expect, it } from 'vitest'
import { WorkerDeckError, runTeamMove, teamMoveMessage, type WorkerDeckClient } from '../src/index.ts'

function fakeClient(calls: string[], name: string, fail?: Error, gatewayId?: string): WorkerDeckClient {
  return {
    meta: () => {
      calls.push(`${name} meta`)
      return Promise.resolve({ protocolVersion: 1, ...(gatewayId ? { gatewayId } : {}) })
    },
    updateAgent: (id: string, patch: unknown) => {
      calls.push(`${name} update ${id} ${JSON.stringify(patch)}`)
      return fail ? Promise.reject(fail) : Promise.resolve({ agent: { id } })
    },
  } as unknown as WorkerDeckClient
}

function pair(calls: string[], desk?: Error, mac?: Error, macGatewayId: string | null = 'gw-mac') {
  const clients: Record<string, WorkerDeckClient> = {
    mac: fakeClient(calls, 'mac', mac, macGatewayId ?? undefined),
    desk: fakeClient(calls, 'desk', desk, 'gw-desk'),
  }
  return (id: string) => clients[id]
}

const refused = new WorkerDeckError('Pip is a member of a team; teams are one level deep', 409)
const offline = new TypeError('fetch failed')

describe('runTeamMove', () => {
  it('joins on one gateway with a single PATCH', async () => {
    const calls: string[] = []
    const outcome = await runTeamMove(
      { mover: { hostId: 'mac', sessionId: 's1', agentId: 'P' }, lead: { hostId: 'mac', agentId: 'A' }, order: 0 },
      pair(calls),
    )
    expect(outcome).toEqual({ committed: 'yes' })
    expect(calls).toEqual(['mac update P {"lead":"A","order":0}'])
  })

  it('refuses a session that is not an agent before changing anything', async () => {
    const calls: string[] = []
    await expect(
      runTeamMove({ mover: { hostId: 'mac', sessionId: 's2' }, lead: { hostId: 'mac', agentId: 'A' } }, pair(calls)),
    ).rejects.toThrow('only an agent can join a team, and this session is not one')
    expect(calls).toEqual([])
  })

  it("joins a lead on another gateway through the mover's gateway, by the lead gateway's id", async () => {
    const calls: string[] = []
    const outcome = await runTeamMove(
      { mover: { hostId: 'desk', sessionId: 's9', agentId: 'W' }, lead: { hostId: 'mac', agentId: 'A' }, order: 1 },
      pair(calls),
    )
    expect(outcome).toEqual({ committed: 'yes' })
    expect(calls).toEqual(['mac meta', 'desk update W {"lead":"gw-mac:A","order":1}'])
  })

  it("refuses a move to a gateway without a mesh identity, and passes on the mover's gateway refusing an unpaired one", async () => {
    const calls: string[] = []
    const move = { mover: { hostId: 'desk', sessionId: 's9', agentId: 'W' }, lead: { hostId: 'mac', agentId: 'A' } }
    await expect(runTeamMove(move, pair(calls, undefined, undefined, null))).rejects.toThrow(/cannot pair/)
    expect(calls).toEqual(['mac meta'])
    const unpaired = new WorkerDeckError('this gateway is not paired with gw-mac', 404)
    const no = await runTeamMove(move, pair([], unpaired))
    expect(teamMoveMessage(no)).toBe('This gateway is not paired with gw-mac.')
  })

  it('reports a join the paired gateway never answered as withdrawn, in one sentence', async () => {
    const timedOut = new WorkerDeckError('mac did not answer; the join did not go through', 504)
    const outcome = await runTeamMove(
      { mover: { hostId: 'desk', sessionId: 's9', agentId: 'W' }, lead: { hostId: 'mac', agentId: 'A' } },
      pair([], timedOut),
    )
    expect(outcome).toEqual({ committed: 'no', error: timedOut.message })
    expect(teamMoveMessage(outcome)).toBe('Mac did not answer; the join did not go through.')
  })

  it('lets a session that is not an agent leave no team without a call', async () => {
    const calls: string[] = []
    expect(await runTeamMove({ mover: { hostId: 'mac', sessionId: 's2' }, lead: null }, pair(calls))).toEqual({ committed: 'yes' })
    expect(calls).toEqual([])
  })

  it('reports a refusal, and an unanswered join as unknown', async () => {
    const move = { mover: { hostId: 'mac', sessionId: 's1', agentId: 'P' }, lead: { hostId: 'mac', agentId: 'A' } }
    const no = await runTeamMove(move, pair([], undefined, refused))
    expect(no).toEqual({ committed: 'no', error: refused.message })
    expect(teamMoveMessage(no)).toBe('Pip is a member of a team; teams are one level deep.')
    const unknown = await runTeamMove(move, pair([], undefined, offline))
    expect(unknown).toEqual({ committed: 'unknown', error: 'fetch failed' })
    expect(teamMoveMessage(unknown)).toBe('The gateway did not answer, so the move may still have gone through (fetch failed).')
  })

  it('collects every sibling whose order failed instead of stopping at the first', async () => {
    const calls: string[] = []
    const outcome = await runTeamMove(
      {
        mover: { hostId: 'mac', sessionId: 's1', agentId: 'P' },
        lead: { hostId: 'mac', agentId: 'A' },
        siblings: [
          { hostId: 'desk', agentId: 'J', order: 0 },
          { hostId: 'desk', agentId: 'K', order: 2 },
          { hostId: 'mac', agentId: 'L', order: 3 },
        ],
      },
      pair(calls, refused),
    )
    expect(outcome).toEqual({
      committed: 'yes',
      unordered: [
        { hostId: 'desk', agentId: 'J' },
        { hostId: 'desk', agentId: 'K' },
      ],
    })
    expect(calls.at(-1)).toBe('mac update L {"order":3}')
    expect(teamMoveMessage(outcome)).toBe('The team order of 2 agents was not saved; drag again to reorder.')
  })

  it('says nothing about a move that simply went through', () => {
    expect(teamMoveMessage({ committed: 'yes' })).toBeUndefined()
  })
})
