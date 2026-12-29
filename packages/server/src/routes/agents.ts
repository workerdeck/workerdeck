import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { AVATAR_SEED_MAX } from '@workerdeck/core'
import {
  agentFaceError,
  avatarChoiceError,
  type AgentFace,
  type AvatarChoice,
  type AgentResponse,
  type CreateAgentRequest,
  type RetireAgentRequest,
  type RetiredAgentsResponse,
  type SessionInfo,
  type UpdateAgentRequest,
} from '@workerdeck/protocol'
import type { ServerContext } from '../context.ts'
import { fail, json, readJsonBody, requireMethod } from '../lib/http.ts'
import { refuseRemovedFields } from '../lib/removed-fields.ts'
import type { AuthContext } from '../services/auth.ts'
import { isAgentRefusal, type AgentRefusal } from '../services/agents.ts'
import type { StoredAgent } from '../services/agent-store.ts'
import {
  agentInfoOf,
  createNamedSession,
  finishRetired,
  pastConversations,
  requestFromConfig,
  retireAgent,
  updateAgent,
} from './named-sessions.ts'
import { conversationGuard, expectedGenerationOf } from './conversations.ts'
import { sessionInfoOf } from './session-lookup.ts'

const CREATE_FIELDS = new Set<string>(['name', 'config', 'prompt', 'lead'] satisfies (keyof CreateAgentRequest)[])

export async function handleAgents(
  ctx: ServerContext,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  auth: AuthContext,
): Promise<void> {
  const agents = ctx.agents
  const rest = pathname.slice((ctx.basePath + '/agents').length).replace(/^\//, '')
  if (rest === '') {
    requireMethod(req, 'GET', 'POST')
    if (req.method === 'GET') {
      if (new URL(req.url ?? '', 'http://x').searchParams.get('retired') === '1') {
        const retired = await Promise.all(
          agents.tombstones().map(async (tombstone) => agents.retiredInfo(tombstone, await pastConversations(ctx, tombstone.id, auth))),
        )
        json(res, 200, { retired } satisfies RetiredAgentsResponse)
        return
      }
      const listed = agents.list().map((info) => agents.get(info.id)!)
      json(res, 200, { agents: await Promise.all(listed.map(async (agent) => agentInfoOf(ctx, agent, await ctx.records.get(agent.id)))) })
      return
    }
    await createAgent(ctx, req, res, auth)
    return
  }
  const [id, action, ...extra] = rest.split('/').map(decodeURIComponent)
  const tombstone = id === undefined ? undefined : agents.tombstone(id)
  if (tombstone && action === undefined && req.method === 'DELETE') {
    await ctx.locks.run([tombstone.id], () => finishRetired(ctx, tombstone.id))
    json(res, 200, { retired: [tombstone.id], released: [] })
    return
  }
  const agent = id === undefined ? undefined : agents.get(id)
  if (!agent || extra.length > 0) {
    fail(404, 'agent not found')
  }
  if (action === 'avatar') {
    requireMethod(req, 'POST')
    const body = await readJsonBody(req, ctx.maxBodyBytes)
    if (!isRecord(body) || (('face' in body || 'seed' in body) && Object.keys(body).length !== 1)) {
      fail(400, 'send a face or seed alone, or choose an animal or color')
    }
    if (body.face !== undefined) {
      const error = agentFaceError(body.face)
      if (error) {
        fail(400, error)
      }
    }
    const request = body.face !== undefined ? { face: body.face as AgentFace } : 'seed' in body ? { seed: readSeed(body.seed) } : body
    const changed = await changeFace(ctx, agent, request)
    if (isAgentRefusal(changed)) {
      fail(changed.status, changed.error)
    }
    await respond(ctx, res, 200, changed)
    return
  }
  if (action !== undefined) {
    fail(404, 'agent not found')
  }
  requireMethod(req, 'GET', 'PATCH', 'DELETE')
  if (req.method === 'GET') {
    await respond(ctx, res, 200, agent)
    return
  }
  if (req.method === 'PATCH') {
    const patch = (await readJsonBody(req, ctx.maxBodyBytes)) as UpdateAgentRequest
    const updated = await updateAgent(ctx, agent, isRecord(patch) ? patch : {}, auth)
    if (isAgentRefusal(updated)) {
      fail(updated.status, updated.error)
    }
    await respond(ctx, res, 200, updated)
    return
  }
  const body = ((await readJsonBody(req, ctx.maxBodyBytes)) ?? {}) as RetireAgentRequest
  const guard = conversationGuard(ctx, agent.id, auth, expectedGenerationOf(body))
  const outcome = await retireAgent(ctx, agent.id, body.members === 'retire' ? 'retire' : 'release', async () =>
    guard(await ctx.records.get(agent.id)),
  )
  json(res, 200, { retired: outcome.retired.map((a) => a.id), released: outcome.released.map((a) => a.id) })
}

async function createAgent(ctx: ServerContext, req: IncomingMessage, res: ServerResponse, auth: AuthContext) {
  const body = (await readJsonBody(req, ctx.maxBodyBytes)) as CreateAgentRequest
  if (!isRecord(body)) {
    fail(400, 'request body must be a JSON object')
  }
  refuseRemovedFields(body)
  const unknown = Object.keys(body).filter((key) => !CREATE_FIELDS.has(key))
  if (unknown.length > 0) {
    fail(400, `unsupported field${unknown.length === 1 ? '' : 's'}: ${unknown.join(', ')}`)
  }
  const config = isRecord(body.config) ? body.config : {}
  const prompt = typeof body.prompt === 'string' ? body.prompt : undefined
  const created = await createNamedSession(ctx, { ...body, config }, requestFromConfig(config, prompt), auth)
  await respond(ctx, res, 201, created.agent, created.session)
}

function readSeed(seed: unknown): string | undefined {
  if (seed === undefined) {
    return undefined
  }
  if (typeof seed !== 'string' || seed.trim().length === 0 || seed.length > AVATAR_SEED_MAX) {
    fail(400, `seed must be a string of at most ${AVATAR_SEED_MAX} characters`)
  }
  return seed.trim()
}

export async function changeFace(
  ctx: ServerContext,
  agent: StoredAgent,
  request: AvatarChoice | { face: AgentFace },
): Promise<StoredAgent | AgentRefusal> {
  if ('face' in request) {
    return ctx.agents.patch(agent.id, (current) => ({ ...current, face: request.face }))
  }
  const error = avatarChoiceError(request)
  if (error) {
    return { status: 400, error }
  }
  const session = await sessionInfoOf(ctx, agent.id)
  return ctx.agents.patch(agent.id, (current) => {
    const reroll = request.seed !== undefined || (!request.animal && !request.color)
    const avatarSeed = reroll ? (request.seed ?? randomUUID()) : current.avatarSeed
    const face = reroll || !current.face ? ctx.agents.assignFace(current, avatarSeed, session?.cwd) : current.face
    return {
      ...current,
      avatarSeed,
      face: { ...face, ...(request.animal ? { animal: request.animal } : {}), ...(request.color ? { color: request.color } : {}) },
    }
  })
}

async function respond(ctx: ServerContext, res: ServerResponse, status: number, agent: StoredAgent, session?: SessionInfo): Promise<void> {
  const info = session ?? (await sessionInfoOf(ctx, agent.id))
  const current = ctx.agents.get(agent.id) ?? agent
  const body: AgentResponse = { agent: agentInfoOf(ctx, current, await ctx.records.get(agent.id)) }
  if (info) {
    body.session = ctx.projects.withProject(info)
  }
  json(res, status, body)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
