import { refuseJobInput, type BypassOption } from '../lib/permissions.ts'
import {
  PEER_MESSAGE_MAX_CHARS,
  PEER_RECENT_DEFAULT,
  PEER_RECENT_MAX,
  peerSummary,
  recentLines,
  type PeerDenyResult,
  type PeerDirectory,
  type PeerInterruptResult,
  type PeerPeek,
  type PeerResetResult,
  type PeerSendOptions,
  type PeerSendResult,
  type PeerMention,
  type PeerSessionSummary,
  type Runner,
} from '@workerdeck/core'
import {
  PEER_MENTION_MAX,
  peerMentionKey,
  peerMentionSlug,
  peerOps,
  qualifyAgent,
  scanPeerMentions,
  type MessageOrigin,
  type ProfileEngine,
  type PeerOps,
  type SessionEvent,
  type SessionInfo,
} from '@workerdeck/protocol'
import { scopeMatches } from '../lib/scope.ts'
import { isUnknownOutcome, MeshUnreachableError, type MeshListRow, type MeshService } from '../mesh/service.ts'
import { meshReaches, meshTargetReaches, type MeshReach, type MeshSender, type MeshTarget } from '../mesh/policy.ts'
import type { LateBoundRefs } from '../options.ts'
import type { MemberResetRequest } from './context-resets.ts'
import type { ProjectInfoService } from './project-info.ts'
import type { SessionRegistry } from './registry.ts'

export type PeerServiceOptions = {
  enabled?: boolean
  maxMessageChars?: number
  perMinute?: number
  maxHops?: number
}

export type PeerServiceDeps = {
  refs: LateBoundRefs
  projects: ProjectInfoService
  // A job running in bypass under `disableBypassPermissions: 'sessions'` takes no peer message (`refuseJobInput`).
  disableBypassPermissions?: BypassOption
  // A reason to hold a message back from a session for now (a cut or a retirement in flight).
  refuse?: (sessionId: string) => string | undefined
  // A session no peer may see or reach: a retired agent's whose close has not finished.
  hidden?: (sessionId: string) => boolean
  resets?: { requestMember(sessionId: string, request: MemberResetRequest): void }
  liveShell?: (sessionId: string) => boolean
  onError?: (error: unknown, sessionId: string) => void
  options?: PeerServiceOptions
  // Paired gateways: the mesh, and this gateway's agents as the target-side checks read them.
  mesh?: () => MeshService | undefined
  agent?: (id: string) => MeshTarget | undefined
  // Gateway config: supervisor agent id -> the lead agent ids it supervises. Ids, never names: a rename needs no card.
  supervisors?: Readonly<Record<string, readonly string[]>>
  log?: (line: string) => void
}

const DEFAULT_PER_MINUTE = 10
const DEFAULT_MAX_HOPS = 12
const WINDOW_MS = 60_000

const NO_OPS: PeerOps = { list: false, send: false, peek: false, reset: false }
const ALL_OPS: PeerOps = { list: true, send: true, peek: true, reset: true }
const PROVIDER_REFUSED =
  "a supervisor cannot interrupt or deny this session's engine (AI SDK provider sessions are excluded); reset it or message it instead"

export function supervisedLeads(supervisors: Readonly<Record<string, readonly string[]>> | undefined, agentId: string): readonly string[] {
  return supervisors !== undefined && Object.hasOwn(supervisors, agentId) ? (supervisors[agentId] ?? []) : []
}

export type PeerService = PeerDirectory & {
  reset: NonNullable<PeerDirectory['reset']>
  interrupt: NonNullable<PeerDirectory['interrupt']>
  deny: NonNullable<PeerDirectory['deny']>
  watch(runner: Runner): () => void
  meshPeek(asker: string, target: string, sender: MeshSender, recent?: number): Promise<PeerPeek | undefined>
  meshSend(asker: string, target: string, sender: MeshSender, text: string, hops: string[], valid?: () => boolean): Promise<PeerSendResult>
  meshReset(asker: string, target: string, by: MeshSender, prompt?: string, valid?: () => boolean): Promise<PeerResetResult>
}

export const OUTCOME_UNKNOWN =
  'outcome unknown: the paired gateway stopped answering after the message went out, so it may or may not have arrived. Do not resend it blindly; check with peers_peek or ask.'

// Session-to-session messaging inside one gateway. Visibility is the session-scope rule the HTTP routes enforce,
// applied with the *sender's* scope as the principal: a scoped session sees the sessions a scoped client would.
export function createPeerService(deps: PeerServiceDeps): PeerService {
  const perMinute = deps.options?.perMinute ?? DEFAULT_PER_MINUTE
  const maxChars = deps.options?.maxMessageChars ?? PEER_MESSAGE_MAX_CHARS
  const maxHops = deps.options?.maxHops ?? DEFAULT_MAX_HOPS
  const sent = new Map<string, number[]>()
  // The chain of sessions that led to the last peer message each session received, cleared when a human speaks to
  // it: two agents answering each other without a person in the loop is the loop this bounds.
  const inbound = new Map<string, string[]>()

  // Local only, by agent id: a qualified mesh id (`gateway:id`) never matches, and a member's lead must still be a live
  // local agent, since an orphan keeps the raw id of a lead record dropped at startup.
  const supervises = (from: SessionInfo, to: SessionInfo): boolean => {
    const self = from.agent?.id
    const target = to.agent
    if (self === undefined || target === undefined || from.scope !== undefined || to.scope !== undefined || to.id === from.id) {
      return false
    }
    const lead = target.lead ?? target.id
    if (lead.includes(':') || self.includes(':') || (target.lead !== undefined && !liveAgent(target.lead))) {
      return false
    }
    return supervisedLeads(deps.supervisors, self).includes(lead)
  }

  const liveAgent = (agentId: string): boolean => deps.agent?.(agentId) !== undefined && deps.hidden?.(agentId) !== true

  const audit = (me: SessionInfo, action: string): void => {
    deps.log?.(`supervisor ${me.agent?.name ?? me.id} (${me.id}) ${action}`)
  }

  const opsBetween = (from: SessionInfo, to: SessionInfo): PeerOps => {
    if (to.id === from.id || !scopeMatches(from.scope, to.scope)) {
      return NO_OPS
    }
    return supervises(from, to) ? ALL_OPS : peerOps(from, to)
  }

  const registry = (): SessionRegistry => {
    const found = deps.refs.registry
    if (!found) {
      throw new Error('peer messaging is not ready')
    }
    return found
  }

  const allSessions = async (): Promise<SessionInfo[]> => {
    const live = registry().list()
    const dormant = (await deps.refs.parking?.listInfo()) ?? []
    return [...live, ...dormant].filter((info) => deps.hidden?.(info.id) !== true).map((info) => deps.projects.withProject(info))
  }

  const infoOf = async (id: string): Promise<SessionInfo | undefined> => {
    if (deps.hidden?.(id)) {
      return undefined
    }
    const live = registry().get(id)?.info()
    if (live) {
      return deps.projects.withProject(live)
    }
    const record = await deps.refs.parking?.get(id)
    return record ? deps.projects.withProject(record.info) : undefined
  }

  const sender = async (from: string): Promise<SessionInfo> => {
    const info = await infoOf(from)
    if (!info) {
      throw new Error(`unknown sender session: ${from}`)
    }
    return info
  }

  const recentOf = (sessionId: string, recent: number | undefined): { runner: Runner | undefined; lines: string[] } => {
    const limit = Math.min(Math.max(recent ?? PEER_RECENT_DEFAULT, 0), PEER_RECENT_MAX)
    const runner = registry().get(sessionId)
    const events: SessionEvent[] = []
    if (runner && limit > 0) {
      runner.subscribe((event) => events.push(event), 0, { truncateResults: true, imageRefs: true })()
    }
    return { runner, lines: recentLines(events, limit) }
  }

  const underRateLimit = (from: string, to: string): boolean => {
    const key = `${from}->${to}`
    const now = Date.now()
    const recent = (sent.get(key) ?? []).filter((at) => now - at < WINDOW_MS)
    if (recent.length >= perMinute) {
      sent.set(key, recent)
      return false
    }
    recent.push(now)
    sent.set(key, recent)
    return true
  }

  // A paired gateway's session, addressed `gatewayId:sessionId`; undefined for anything local.
  const remoteOf = (sessionId: string): { mesh: MeshService; gatewayId: string; id: string } | undefined => {
    const mesh = deps.mesh?.()
    const at = sessionId.indexOf(':')
    if (!mesh || at <= 0) {
      return undefined
    }
    const gatewayId = sessionId.slice(0, at)
    return mesh.pairs().some((pair) => pair.gatewayId === gatewayId) ? { mesh, gatewayId, id: sessionId.slice(at + 1) } : undefined
  }

  const remoteRows = async (me: SessionInfo): Promise<Array<{ gatewayId: string; name: string; row: MeshListRow }>> => {
    const mesh = deps.mesh?.()
    if (!mesh || me.scope !== undefined || !me.agent) {
      return []
    }
    return (await mesh.rows()).flatMap(({ gatewayId, name, rows }) => rows.map((row) => ({ gatewayId, name, row })))
  }

  const findRemote = async (me: SessionInfo, gatewayId: string, id: string) => {
    const own = deps.mesh?.()?.identity.gatewayId ?? ''
    const found = (await remoteRows(me)).find((entry) => entry.gatewayId === gatewayId && entry.row.session.id === id)
    return found
      ? { ...found, peek: remoteReach(me, gatewayId, found.row, 'peek', own), send: remoteReach(me, gatewayId, found.row, 'send', own) }
      : undefined
  }

  const list = async (from: string): Promise<PeerSessionSummary[]> => {
    const me = await sender(from)
    const reachable = (await allSessions()).filter((info) => opsBetween(me, info).list)
    const supervisedCount = reachable.filter((info) => supervises(me, info)).length
    if (supervisedCount > 0) {
      audit(me, `listed ${supervisedCount} supervised sessions`)
    }
    const local = reachable.sort((a, b) => (b.lastActivityAt ?? b.createdAt) - (a.lastActivityAt ?? a.createdAt)).map(peerSummary)
    const own = deps.mesh?.()?.identity.gatewayId ?? ''
    const remote = (await remoteRows(me)).flatMap(({ gatewayId, name, row }): PeerSessionSummary[] => {
      if (!remoteReach(me, gatewayId, row, 'peek', own)) {
        return []
      }
      const send = remoteReach(me, gatewayId, row, 'send', own)
      return [{ ...row.session, id: `${gatewayId}:${row.session.id}`, gateway: name, allow: send ? ['send', 'peek'] : ['peek'] }]
    })
    return [...local, ...remote]
  }

  const notice = async (from: string): Promise<string | undefined> => {
    const mesh = deps.mesh?.()
    const me = await infoOf(from)
    if (!mesh || !me?.agent || me.scope !== undefined) {
      return undefined
    }
    const down = mesh.offlinePairs().map((pair) => pair.name)
    return down.length
      ? `Paired gateways not connected right now: ${down.join(', ')}. Their sessions are missing from this list.`
      : undefined
  }

  const remotePeek = async (
    me: SessionInfo,
    target: { mesh: MeshService; gatewayId: string; id: string },
    recent?: number,
  ): Promise<PeerPeek | undefined> => {
    const found = await findRemote(me, target.gatewayId, target.id)
    const fresh = await infoOf(me.id)
    if (
      !found ||
      !fresh ||
      fresh.scope !== undefined ||
      !remoteReach(fresh, target.gatewayId, found.row, 'peek', target.mesh.identity.gatewayId)
    ) {
      return undefined
    }
    try {
      const answer = await target.mesh.request<PeerPeek | null>(target.gatewayId, 'peek', {
        target: target.id,
        sender: attest(fresh),
        recent,
      })
      return answer ? { ...answer, id: `${target.gatewayId}:${answer.id}`, gateway: found.name } : undefined
    } catch {
      return undefined
    }
  }

  const remoteSend = async (
    me: SessionInfo,
    target: { mesh: MeshService; gatewayId: string; id: string },
    text: string,
    options?: PeerSendOptions,
  ): Promise<PeerSendResult> => {
    const qualified = `${target.gatewayId}:${target.id}`
    const found = await findRemote(me, target.gatewayId, target.id)
    const fresh = await infoOf(me.id)
    if (
      !found ||
      !fresh ||
      fresh.scope !== undefined ||
      !remoteReach(fresh, target.gatewayId, found.row, 'send', target.mesh.identity.gatewayId)
    ) {
      return {
        delivered: false,
        reason: found
          ? `${found.row.session.agent ?? qualified} takes no messages from this session (exposure)`
          : `no such session: ${qualified}`,
      }
    }
    if (!underRateLimit(me.id, qualified)) {
      return { delivered: false, reason: `rate limit: at most ${perMinute} messages a minute to one session. Batch what you have to say.` }
    }
    const own = target.mesh.identity.gatewayId
    const hops = [...(options?.hops ?? inbound.get(me.id) ?? [])].map((hop) => (hop.includes(':') ? hop : `${own}:${hop}`))
    try {
      const result = await target.mesh.request<PeerSendResult>(target.gatewayId, 'send', {
        target: target.id,
        sender: attest(fresh),
        text,
        hops,
      })
      return result.delivered ? { ...result, sessionId: qualified } : result
    } catch (error) {
      if (error instanceof MeshUnreachableError) {
        return { delivered: false, reason: error.message }
      }
      return {
        delivered: false,
        reason: isUnknownOutcome(error) ? OUTCOME_UNKNOWN : error instanceof Error ? error.message : String(error),
      }
    }
  }

  const targetReach = (reach: MeshReach, info: SessionInfo, asker: string, from: MeshSender): boolean => {
    const agent = deps.agent?.(info.id)
    if (!agent || info.scope !== undefined) {
      return false
    }
    return meshTargetReaches(reach, agent, asker, from, (id) => deps.agent?.(id))
  }

  const meshPeek = async (asker: string, target: string, from: MeshSender, recent?: number): Promise<PeerPeek | undefined> => {
    const info = await infoOf(target)
    if (!info || !targetReach('peek', info, asker, from)) {
      return undefined
    }
    const { runner, lines } = recentOf(target, recent)
    return {
      ...peerSummary(info),
      live: runner !== undefined,
      checklist: info.checklist,
      pendingApprovals: runner ? runner.pendingApprovals.map((request) => request.title ?? request.toolName) : [],
      recent: lines,
    }
  }

  const meshSend = async (
    asker: string,
    target: string,
    from: MeshSender,
    text: string,
    hops: string[],
    valid: () => boolean = () => true,
  ): Promise<PeerSendResult> => {
    if (text.length > maxChars) {
      return {
        delivered: false,
        reason: `message is ${text.length} characters; the limit is ${maxChars}. Write it to a file and send the path.`,
      }
    }
    const info = await infoOf(target)
    if (!valid() || !info || !targetReach('send', info, asker, from)) {
      return { delivered: false, reason: `no such session: ${target}` }
    }
    const qualified = `${asker}:${from.sessionId}`
    const origin: MessageOrigin = {
      kind: 'peer',
      sessionId: qualified,
      ...(from.name ? { name: from.name } : {}),
      ...(isEngine(from.engine) ? { engine: from.engine } : {}),
      hostId:
        deps
          .mesh?.()
          ?.pairs()
          .find((pair) => pair.gatewayId === asker)?.name ?? asker,
      hops: [...hops, qualified],
    }
    return deliver(info, text, origin, qualified, (current) => valid() && targetReach('send', current, asker, from))
  }

  const peek = async (from: string, sessionId: string, options?: { recent?: number }): Promise<PeerPeek | undefined> => {
    const me = await sender(from)
    const remote = remoteOf(sessionId)
    if (remote) {
      return remotePeek(me, remote, options?.recent)
    }
    const info = await infoOf(sessionId)
    if (!info || !opsBetween(me, info).peek) {
      return undefined
    }
    const { runner, lines } = recentOf(sessionId, options?.recent)
    const supervisor = supervises(me, info)
    if (supervisor) {
      audit(me, `peeked at ${sessionId}`)
    }
    const pending = runner?.pendingApprovals ?? []
    return {
      ...peerSummary(info),
      live: runner !== undefined,
      checklist: info.checklist,
      pendingApprovals: pending.map((request) => request.title ?? request.toolName),
      ...(supervisor ? { approvals: pending.map((request) => ({ requestId: request.id, title: request.title ?? request.toolName })) } : {}),
      recent: lines,
    }
  }

  const send = async (from: string, sessionId: string, text: string, options?: PeerSendOptions): Promise<PeerSendResult> => {
    const me = await sender(from)
    if (sessionId === from) {
      return { delivered: false, reason: 'that is this session' }
    }
    if (text.length > maxChars) {
      return {
        delivered: false,
        reason: `message is ${text.length} characters; the limit is ${maxChars}. Write it to a file and send the path.`,
      }
    }
    const remote = remoteOf(sessionId)
    if (remote) {
      return remoteSend(me, remote, text, options)
    }
    const target = await infoOf(sessionId)
    if (!target || !opsBetween(me, target).send) {
      return { delivered: false, reason: `no such session: ${sessionId}` }
    }
    const hops = [...(options?.hops ?? inbound.get(from) ?? []), from]
    const origin: MessageOrigin = { kind: 'peer', sessionId: from, name: me.agent?.name ?? me.title, engine: me.engine, hops }
    const result = await deliver(target, text, origin, from, (current) => opsBetween(me, current).send)
    if (result.delivered && supervises(me, target)) {
      audit(me, `sent a message to ${sessionId}`)
    }
    return result
  }

  // `allowed` runs again on the woken session, right before the message lands: its team may have
  // changed while it woke.
  const deliver = async (
    target: SessionInfo,
    text: string,
    origin: MessageOrigin,
    rateKey: string | undefined,
    allowed: (current: SessionInfo) => boolean,
  ): Promise<PeerSendResult> => {
    const sessionId = target.id
    if (target.status === 'closed' || target.status === 'failed') {
      return { delivered: false, reason: `session ${sessionId} is ${target.status}` }
    }
    const hops = origin.hops ?? []
    if (hops.length > maxHops) {
      return {
        delivered: false,
        reason: `${hops.length} messages have passed between sessions without a person speaking; stop and ask your user before continuing.`,
      }
    }
    if (rateKey !== undefined && !underRateLimit(rateKey, sessionId)) {
      return { delivered: false, reason: `rate limit: at most ${perMinute} messages a minute to one session. Batch what you have to say.` }
    }
    const held = deps.refuse?.(sessionId)
    if (held) {
      return { delivered: false, reason: held }
    }
    const runner = (await deps.refs.parking?.ensureLive(sessionId)) ?? registry().get(sessionId)
    const heldNow = deps.refuse?.(sessionId)
    if (heldNow) {
      return { delivered: false, reason: heldNow }
    }
    if (!runner) {
      return { delivered: false, reason: `session ${sessionId} could not be woken` }
    }
    if (!allowed(deps.projects.withProject(runner.info()))) {
      return { delivered: false, reason: `no such session: ${sessionId}` }
    }
    const locked = refuseJobInput(runner.info(), deps.disableBypassPermissions)
    if (locked) {
      return { delivered: false, reason: locked }
    }
    const before = runner.info().status
    try {
      runner.sendMessage(text, undefined, { origin })
    } catch (error) {
      return { delivered: false, reason: error instanceof Error ? error.message : String(error) }
    }
    inbound.set(sessionId, hops)
    return {
      delivered: true,
      sessionId,
      name: target.agent?.name ?? target.title,
      queued: before === 'running' || before === 'awaiting_approval',
    }
  }

  const keptForHuman = (info: SessionInfo, runner: Runner | undefined): string | undefined => {
    if ((runner?.pendingApprovals.length ?? 0) > 0 || info.pendingPermissionCount > 0 || info.status === 'awaiting_approval') {
      return 'it is waiting on an approval; leave it for the human'
    }
    if (info.statusLabel?.waitingOn === 'human') {
      return 'it is waiting on the human; leave it for them'
    }
    if (deps.liveShell?.(info.id)) {
      return 'it has a running shell; ask it to finish or stop the shell first'
    }
    return undefined
  }

  const reset = async (from: string, sessionId: string, options?: { prompt?: string }): Promise<PeerResetResult> => {
    const me = await sender(from)
    if (sessionId === from) {
      return { scheduled: false, reason: 'that is this session; use context_reset for your own context' }
    }
    if (!deps.resets) {
      return { scheduled: false, reason: 'agent context resets are turned off on this gateway' }
    }
    const prompt = options?.prompt
    if (prompt !== undefined && prompt.length > maxChars) {
      return {
        scheduled: false,
        reason: `the prompt is ${prompt.length} characters; the limit is ${maxChars}. Write it to a file and send the path.`,
      }
    }
    const remote = remoteOf(sessionId)
    if (remote) {
      return remoteReset(me, remote, prompt)
    }
    const target = await infoOf(sessionId)
    const ops = target ? opsBetween(me, target) : NO_OPS
    if (!target || !ops.reset) {
      return { scheduled: false, reason: ops.list ? `only its own team lead can reset ${sessionId}` : `no such session: ${sessionId}` }
    }
    if (target.status === 'closed' || target.status === 'failed') {
      return { scheduled: false, reason: `session ${sessionId} is ${target.status}` }
    }
    const kept = keptForHuman(target, registry().get(sessionId))
    if (kept) {
      return { scheduled: false, reason: kept }
    }
    const held = deps.refuse?.(sessionId)
    if (held) {
      return { scheduled: false, reason: held }
    }
    const runner = (await deps.refs.parking?.ensureLive(sessionId)) ?? registry().get(sessionId)
    if (!runner) {
      return { scheduled: false, reason: `session ${sessionId} could not be woken` }
    }
    const hops = [...(inbound.get(from) ?? []), from]
    if (prompt !== undefined && hops.length > maxHops) {
      return {
        scheduled: false,
        reason: `${hops.length} messages have passed between sessions without a person speaking; stop and ask your user before continuing.`,
      }
    }
    const current = (): SessionInfo => deps.projects.withProject(runner.info())
    const role = peerOps(me, target).reset ? 'lead' : 'supervisor'
    const leadNow = async (): Promise<SessionInfo | undefined> => {
      const info = await infoOf(from)
      return info === undefined || info.status === 'closed' || info.status === 'failed' ? undefined : info
    }
    const refusal = async (): Promise<string | undefined> => {
      const lead = await leadNow()
      if (!lead) {
        return `its ${role} has ended`
      }
      return (
        deps.refuse?.(sessionId) ?? (opsBetween(lead, current()).reset ? keptForHuman(current(), runner) : `no such session: ${sessionId}`)
      )
    }
    const now = await refusal()
    if (now) {
      return { scheduled: false, reason: now }
    }
    const name = me.agent?.name ?? me.title
    // The cut built a new runner, so both sides are read afresh. The hand-over skips the per-minute message limit.
    const handOver = (): void => {
      if (prompt === undefined) {
        return
      }
      const origin: MessageOrigin = { kind: 'peer', sessionId: from, name, engine: me.engine, hops }
      const lost = (why: string): void =>
        deps.onError?.(new Error(`the prompt for the reset of ${sessionId} was not delivered: ${why}`), from)
      void Promise.all([infoOf(from), infoOf(sessionId)])
        .then(async ([lead, fresh]) => {
          if (!lead || lead.status === 'closed' || lead.status === 'failed' || !fresh) {
            lost('its lead or the member has ended')
            return
          }
          const result = await deliver(fresh, prompt, origin, undefined, (info) => opsBetween(lead, info).send)
          if (!result.delivered) {
            lost(result.reason)
          }
        })
        .catch((error: unknown) => lost(error instanceof Error ? error.message : String(error)))
    }
    const reason = role === 'lead' ? `reset by its lead ${name ?? from}` : `reset by supervisor ${name ?? from}`
    try {
      deps.resets.requestMember(sessionId, { reason, guard: refusal, done: handOver })
    } catch (error) {
      return { scheduled: false, reason: error instanceof Error ? error.message : String(error) }
    }
    if (role === 'supervisor') {
      audit(me, `scheduled a reset of ${sessionId}`)
    }
    return { scheduled: true, sessionId, name: target.agent?.name ?? target.title }
  }

  const supervised = async (from: string, sessionId: string): Promise<{ me: SessionInfo; target: SessionInfo } | string> => {
    const me = await sender(from)
    const target = await infoOf(sessionId)
    if (!target || !opsBetween(me, target).list) {
      return `no such session: ${sessionId}`
    }
    return supervises(me, target) ? { me, target } : `you do not supervise ${sessionId}`
  }

  const interrupt = async (from: string, sessionId: string, reason: string): Promise<PeerInterruptResult> => {
    if (reason.length > maxChars) {
      return {
        interrupted: false,
        reason: `the reason is ${reason.length} characters; the limit is ${maxChars}. Write it to a file and send the path.`,
      }
    }
    const found = await supervised(from, sessionId)
    if (typeof found === 'string') {
      return { interrupted: false, reason: found }
    }
    const { me, target } = found
    const runner = registry().get(sessionId)
    const stop = runner?.interruptDenying?.bind(runner)
    if (target.engine === 'provider' || (runner !== undefined && !stop)) {
      return { interrupted: false, reason: PROVIDER_REFUSED }
    }
    const status = runner?.info().status
    if (!runner || !stop || (status !== 'running' && status !== 'awaiting_approval')) {
      return { interrupted: false, reason: `${target.agent?.name ?? sessionId} is not running a turn` }
    }
    const hops = [...(inbound.get(from) ?? []), from]
    const refused =
      hops.length > maxHops
        ? `${hops.length} messages have passed between sessions without a person speaking; stop and ask your user before continuing.`
        : (deps.refuse?.(sessionId) ?? refuseJobInput(runner.info(), deps.disableBypassPermissions))
    if (refused) {
      return { interrupted: false, reason: refused }
    }
    if (!underRateLimit(from, sessionId)) {
      return {
        interrupted: false,
        reason: `rate limit: at most ${perMinute} messages a minute to one session. Batch what you have to say.`,
      }
    }
    const name = me.agent?.name ?? me.title ?? from
    try {
      const denied = await stop(`denied by supervisor ${name}: ${reason}`)
      audit(me, `interrupted ${sessionId}${denied ? `, denying ${denied} pending approval(s)` : ''}`)
    } catch (error) {
      audit(me, `failed to interrupt ${sessionId}; its pending approvals were denied`)
      throw error
    }
    const origin: MessageOrigin = { kind: 'peer', sessionId: from, name, engine: me.engine, hops }
    const [now, fresh] = await Promise.all([infoOf(from), infoOf(sessionId)])
    const told =
      now && fresh
        ? await deliver(fresh, reason, origin, undefined, (current) => supervises(now, current))
        : { delivered: false as const, reason: 'the supervisor or the session has ended' }
    if (!told.delivered) {
      deps.onError?.(new Error(`the reason for the interrupt of ${sessionId} was not delivered: ${told.reason}`), from)
    }
    return { interrupted: true, sessionId, name: target.agent?.name ?? target.title, told: told.delivered }
  }

  const deny = async (from: string, sessionId: string, options: { requestId?: string; reason: string }): Promise<PeerDenyResult> => {
    if (options.reason.length > maxChars) {
      return { denied: 0, reason: `the reason is ${options.reason.length} characters; the limit is ${maxChars}` }
    }
    const found = await supervised(from, sessionId)
    if (typeof found === 'string') {
      return { denied: 0, reason: found }
    }
    const { me, target } = found
    if (target.engine === 'provider') {
      return { denied: 0, reason: PROVIDER_REFUSED }
    }
    const runner = registry().get(sessionId)
    const pending = (runner?.pendingApprovals ?? []).filter(
      (request) => options.requestId === undefined || request.id === options.requestId,
    )
    if (!runner || pending.length === 0) {
      return {
        denied: 0,
        reason:
          options.requestId === undefined
            ? `${sessionId} has no pending approvals`
            : `no pending approval ${options.requestId} on ${sessionId}`,
      }
    }
    const name = me.agent?.name ?? me.title ?? from
    const message = `denied by supervisor ${name}: ${options.reason}`
    const denied = pending.filter((request) => runner.resolvePermission(request.id, { behavior: 'deny', message })).length
    audit(me, `denied ${denied} pending approval(s) of ${sessionId}`)
    return denied > 0
      ? { denied, sessionId, name: target.agent?.name ?? target.title }
      : { denied: 0, reason: 'the approvals were already answered' }
  }

  const remoteReset = async (
    me: SessionInfo,
    target: { mesh: MeshService; gatewayId: string; id: string },
    prompt?: string,
  ): Promise<PeerResetResult> => {
    const qualified = `${target.gatewayId}:${target.id}`
    const leads = deps.agent?.(me.id)?.remoteMembers?.some((m) => m.gatewayId === target.gatewayId && m.agentId === target.id) === true
    if (!leads) {
      return { scheduled: false, reason: `only its own team lead can reset ${qualified}` }
    }
    try {
      const result = await target.mesh.request<PeerResetResult>(target.gatewayId, 'reset', {
        target: target.id,
        by: attest(me),
        ...(prompt === undefined ? {} : { prompt }),
      })
      return result.scheduled ? { ...result, sessionId: qualified } : result
    } catch (error) {
      if (error instanceof MeshUnreachableError) {
        return { scheduled: false, reason: error.message }
      }
      return {
        scheduled: false,
        reason: isUnknownOutcome(error) ? OUTCOME_UNKNOWN : error instanceof Error ? error.message : String(error),
      }
    }
  }

  // A lead on a paired gateway resets its member here: authorized by this gateway's own edge, read again before the cut.
  const meshReset = async (
    asker: string,
    target: string,
    by: MeshSender,
    prompt?: string,
    valid: () => boolean = () => true,
  ): Promise<PeerResetResult> => {
    const edge = (): boolean => valid() && by.agentId !== undefined && deps.agent?.(target)?.lead === `${asker}:${by.agentId}`
    if (!deps.resets) {
      return { scheduled: false, reason: 'agent context resets are turned off on that gateway' }
    }
    if (prompt !== undefined && prompt.length > maxChars) {
      return {
        scheduled: false,
        reason: `the prompt is ${prompt.length} characters; the limit is ${maxChars}. Write it to a file and send the path.`,
      }
    }
    const info = await infoOf(target)
    if (!info || !edge()) {
      return { scheduled: false, reason: `only its own team lead can reset ${target}` }
    }
    if (info.status === 'closed' || info.status === 'failed') {
      return { scheduled: false, reason: `session ${target} is ${info.status}` }
    }
    const kept = keptForHuman(info, registry().get(target)) ?? deps.refuse?.(target)
    if (kept) {
      return { scheduled: false, reason: kept }
    }
    const runner = (await deps.refs.parking?.ensureLive(target)) ?? registry().get(target)
    if (!runner) {
      return { scheduled: false, reason: `session ${target} could not be woken` }
    }
    const current = (): SessionInfo => deps.projects.withProject(runner.info())
    const refusal = async (): Promise<string | undefined> =>
      edge() ? (deps.refuse?.(target) ?? keptForHuman(current(), runner)) : 'its lead left the team'
    const qualified = `${asker}:${by.sessionId}`
    const handOver = (): void => {
      if (prompt === undefined) {
        return
      }
      const origin: MessageOrigin = {
        kind: 'peer',
        sessionId: qualified,
        ...(by.name ? { name: by.name } : {}),
        ...(isEngine(by.engine) ? { engine: by.engine } : {}),
        hops: [qualified],
      }
      void infoOf(target)
        .then(async (fresh) => {
          const result =
            fresh && edge()
              ? await deliver(fresh, prompt, origin, undefined, () => edge())
              : { delivered: false as const, reason: 'its lead left the team' }
          if (!result.delivered) {
            deps.onError?.(new Error(`the prompt for the reset of ${target} was not delivered: ${result.reason}`), target)
          }
        })
        .catch((error: unknown) => deps.onError?.(error, target))
    }
    try {
      deps.resets.requestMember(target, { reason: `reset by its lead ${by.name ?? qualified}`, guard: refusal, done: handOver })
    } catch (error) {
      return { scheduled: false, reason: error instanceof Error ? error.message : String(error) }
    }
    return { scheduled: true, sessionId: target, name: info.agent?.name ?? info.title }
  }

  const watch = (runner: Runner): (() => void) =>
    runner.subscribe((event) => {
      if (event.type === 'user_message' && !event.origin && !event.synthetic && event.parentToolUseId == null && !event.replay) {
        inbound.delete(runner.id)
      }
    }, runner.info().lastSeq)

  return {
    list,
    peek,
    send,
    reset,
    notice,
    interrupt,
    deny,
    watch,
    meshPeek,
    meshSend,
    meshReset,
  }
}

function attest(me: SessionInfo): MeshSender {
  const agent = me.agent
  return {
    sessionId: me.id,
    ...(agent ? { agentId: agent.id } : {}),
    ...((agent?.name ?? me.title) ? { name: agent?.name ?? me.title } : {}),
    ...(me.engine ? { engine: me.engine } : {}),
    ...(agent?.exposure ? { exposure: agent.exposure } : {}),
    ...(agent?.lead ? { lead: agent.lead } : {}),
  }
}

function remoteReach(me: SessionInfo, gatewayId: string, row: MeshListRow, reach: MeshReach, own: string): boolean {
  return meshReaches(reach, qualifyAgent(me.agent, own), qualifyAgent(row.agent, gatewayId))
}

function isEngine(value: string | undefined): value is ProfileEngine {
  return value === 'claude' || value === 'codex' || value === 'provider' || value === 'gemini'
}

// A session id is a handle a person may paste, so a full id and an unambiguous prefix resolve too. `rows` is the
// sender's whole directory, newest-first.
export function resolvePeerMentions(rows: readonly PeerSessionSummary[], text: string): PeerMention[] {
  const tokens = scanPeerMentions(text)
  if (tokens.length === 0) {
    return []
  }
  const byKey = new Map<string, PeerSessionSummary[]>()
  const add = (key: string, row: PeerSessionSummary) => {
    const held = byKey.get(key)
    if (held) {
      held.push(row)
    } else {
      byKey.set(key, [row])
    }
  }
  for (const row of rows) {
    const keys = new Set([peerMentionKey(peerMentionSlug(row.title, row.id)), peerMentionKey(row.id)])
    if (row.agent) {
      keys.add(peerMentionKey(peerMentionSlug(row.agent, row.id)))
    }
    for (const key of keys) {
      add(key, row)
    }
  }
  const resolved: PeerMention[] = []
  const seen = new Set<string>()
  for (const token of tokens) {
    const key = peerMentionKey(token.body)
    const exact = byKey.get(key)
    // Local rows come first, newest-first, so a shared title resolves to the closest session that
    // moved last and the envelope names the others rather than choosing silently.
    const matches = exact ?? (key.length >= 4 ? rows.filter((row) => row.id.startsWith(key)) : [])
    const target = matches[0]
    if (!target || (matches.length > 1 && !exact)) {
      continue
    }
    if (seen.has(target.id)) {
      continue
    }
    seen.add(target.id)
    const others = matches.slice(1, 4).map((row) => row.id)
    resolved.push({
      typed: token.body,
      id: target.id,
      name: target.agent ?? target.title,
      engine: target.engine,
      status: target.status,
      cwd: target.cwd,
      ...(others.length ? { ambiguousWith: others } : {}),
    })
    if (resolved.length >= PEER_MENTION_MAX) {
      break
    }
  }
  return resolved
}

// Asks the directory only when the text holds a `#` token, so an ordinary message costs no listing.
export async function mentionsFor(directory: PeerDirectory, from: string, text: string): Promise<PeerMention[]> {
  return scanPeerMentions(text).length === 0 ? [] : resolvePeerMentions(await directory.list(from), text)
}
