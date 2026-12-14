import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  qualifyAgent,
  type AgentRef,
  type GatewayIdentityResponse,
  type MeshPairResponse,
  type MeshPairsResponse,
  type MeshRow,
  type MeshRowsResponse,
} from '@workerdeck/protocol'
import type { ServerContext } from '../context.ts'
import { fail, json, readJsonBody, requireMethod } from '../lib/http.ts'
import type { MeshService } from '../mesh/service.ts'

export async function handleMesh(ctx: ServerContext, req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
  const mesh = ctx.mesh
  if (!mesh) {
    fail(404, 'this gateway has no mesh')
  }
  const rest = pathname.slice((ctx.basePath + '/mesh').length)
  if (rest === '/pair') {
    requireMethod(req, 'POST')
    const body = ((await readJsonBody(req, ctx.maxBodyBytes)) ?? {}) as { link?: unknown }
    json(res, 200, { pair: await mesh.pair(body.link) } satisfies MeshPairResponse)
    return
  }
  if (rest === '/join') {
    requireMethod(req, 'POST')
    json(res, 200, mesh.join(await readJsonBody(req, ctx.maxBodyBytes)))
    return
  }
  if (rest === '/pairs') {
    requireMethod(req, 'GET')
    json(res, 200, { ...mesh.identity, pairs: mesh.pairList() } satisfies MeshPairsResponse)
    return
  }
  if (rest.startsWith('/pairs/')) {
    requireMethod(req, 'DELETE')
    const gatewayId = decodeURIComponent(rest.slice('/pairs/'.length))
    if (!mesh.unpair(gatewayId)) {
      fail(404, `not paired with ${gatewayId}`)
    }
    json(res, 200, { unpaired: gatewayId })
    return
  }
  if (rest === '/rows') {
    requireMethod(req, 'GET')
    json(res, 200, { rows: await meshRows(ctx, mesh) } satisfies MeshRowsResponse)
    return
  }
  fail(404, 'not found')
}

export async function handleGateway(ctx: ServerContext, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const mesh = ctx.mesh
  if (!mesh) {
    fail(404, 'this gateway has no mesh identity')
  }
  requireMethod(req, 'GET', 'PATCH')
  if (req.method === 'PATCH') {
    const body = ((await readJsonBody(req, ctx.maxBodyBytes)) ?? {}) as { name?: unknown }
    mesh.rename(body.name)
  }
  json(res, 200, { ...mesh.identity } satisfies GatewayIdentityResponse)
}

// The cached fan-out as session-list rows, plus the remote members a local lead keeps on record whose gateway is not
// connected: those draw as offline, or as unavailable under the name they joined with once the pair is gone. Ids naming this gateway's own agents come back bare, so they match local rows.
export async function meshRows(ctx: ServerContext, mesh: MeshService): Promise<MeshRow[]> {
  const own = mesh.identity.gatewayId
  const bare = (id: string) => (id.startsWith(`${own}:`) ? id.slice(own.length + 1) : id)
  const local = (ref: AgentRef | undefined): AgentRef | undefined => {
    if (!ref) {
      return undefined
    }
    return { ...ref, id: bare(ref.id), ...(ref.lead !== undefined ? { lead: bare(ref.lead) } : {}) }
  }
  const rows: MeshRow[] = []
  for (const { gatewayId, name, rows: answered } of await mesh.rows()) {
    for (const row of answered) {
      const agent = local(qualifyAgent(row.agent, gatewayId))
      rows.push({
        gatewayId,
        gateway: name,
        online: true,
        session: { ...row.session, id: `${gatewayId}:${row.session.id}`, gateway: name },
        ...(agent ? { agent } : {}),
      })
    }
  }
  const seen = new Set(rows.flatMap((row) => (row.agent ? [row.agent.id] : [])))
  for (const lead of ctx.agents.list()) {
    for (const member of lead.remoteMembers ?? []) {
      const id = `${member.gatewayId}:${member.agentId}`
      if (seen.has(id)) {
        continue
      }
      const paired = mesh.pairName(member.gatewayId)
      const gateway = paired ?? member.gateway ?? member.gatewayId
      rows.push({
        gatewayId: member.gatewayId,
        gateway,
        online: false,
        ...(paired === undefined ? { unpaired: true as const } : {}),
        session: { id, gateway, status: 'idle', cwd: '', pendingPermissionCount: 0, agent: member.name, role: 'member', team: lead.name },
        agent: { id, name: member.name, lead: lead.id },
      })
    }
  }
  return rows
}
