import type { IncomingMessage, ServerResponse } from 'node:http'
import { readAuthor } from '@workerdeck/protocol'
import type { ServerContext } from '../context.ts'
import { fail, json, readJsonBody, requireMethod } from '../lib/http.ts'
import type { AuthContext } from '../services/auth.ts'
import { isReactionRequest, supportsReactions } from '../services/reactions.ts'
import type { ResolvedSession } from './session-lookup.ts'

export async function handleReactions(
  ctx: ServerContext,
  req: IncomingMessage,
  res: ServerResponse,
  auth: AuthContext,
  before: ResolvedSession,
  n: number,
  recheck: () => Promise<ResolvedSession>,
): Promise<void> {
  requireMethod(req, 'PUT')
  const author = readAuthor(auth.person)
  const self = ctx.presence.person(author)
  if (!self || !author || !supportsReactions(before.info)) {
    fail(403, 'reactions unavailable')
  }
  const runner = before.runner
  if (!runner) {
    fail(409, 'session is not running')
  }
  const body = await readJsonBody(req, Math.min(ctx.maxBodyBytes, 1024))
  if (!isReactionRequest(body)) {
    fail(400, 'invalid reaction')
  }
  if (body.expectedSelfKey !== self.key) {
    fail(409, 'identity changed, reattach before reacting')
  }
  const { id } = runner
  const guard = () => {
    const info = runner.info()
    if (!ctx.auth.canSee(auth, info) || ctx.agents.tombstone(id)) {
      fail(404, 'session not found')
    }
    if (
      ctx.registry.get(id) !== runner ||
      ctx.locks.gated(id) ||
      info.status === 'closed' ||
      info.status === 'failed' ||
      !supportsReactions(info)
    ) {
      fail(409, 'session changed')
    }
  }
  guard()
  const channel = ctx.reactions.channel(runner, n)
  if (!channel.limits.take(self.key)) {
    res.setHeader('retry-after', '1')
    fail(429, 'too many reactions')
  }
  const snapshot = await ctx.locks.run([id], async () => {
    await recheck()
    return channel.set(body, author, guard)
  })
  json(res, 200, snapshot)
}
