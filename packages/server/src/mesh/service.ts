import type { IncomingMessage } from 'node:http'
import { isIP } from 'node:net'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  parsePairingLink,
  type AgentRef,
  type MeshJoinRequest,
  type MeshJoinResponse,
  type MeshLinkState,
  type MeshPairInfo,
  type PeerSessionSummary,
} from '@workerdeck/protocol'
import { HttpError } from '../lib/http.ts'
import {
  acceptLink,
  connectLink,
  decodeFrame,
  encodeFrame,
  LINK_CLOSE,
  LINK_FRAME_MAX_BYTES,
  LinkUnavailableError,
  type Link,
  type LinkFrame,
} from '../lib/link.ts'
import { isGatewayId, readGatewayName, type GatewayIdentity } from './identity.ts'
import { mintPairSecret, type MeshPair, type MeshPairStore } from './pairs.ts'

export const MESH_PROTOCOL = 1
export const MESH_GATEWAY_HEADER = 'x-workerdeck-gateway'

// A row one gateway answers `list` with: ids bare, the asker qualifies them.
export type MeshListRow = { session: PeerSessionSummary; agent?: AgentRef }

export type MeshEdge = { lead: string; member: string; op?: string }

// The gateway's own side of every method, answered for itself; `asker` is the paired gateway the link authenticated.
export type MeshLocal = {
  list(asker: string): Promise<MeshListRow[]>
  answer(asker: string, method: string, params: Record<string, unknown>, valid?: () => boolean): Promise<unknown>
  // The team edges this gateway holds with `peer`, in the ids `isMember` takes; and the clear for one `peer` denied.
  edges(peer: string): MeshEdge[]
  clearEdge(peer: string, edge: MeshEdge): Promise<void>
  // `peer` goes by a new name: the edges held with it store the name, since they may outlive the pair.
  renamed?(peer: string, name: string): Promise<void>
}

export type MeshServiceOptions = {
  identity: GatewayIdentity
  pairs: MeshPairStore
  local: MeshLocal
  basePath?: string
  rename?: (name: string) => GatewayIdentity
  // This gateway's own address for a pair to dial back, when it has one (remote mode, a public URL).
  publicUrl?: () => string | undefined
  fetch?: typeof fetch
  requestTimeoutMs?: number
  listTimeoutMs?: number
  listCacheMs?: number
  reconcileMs?: number
  heartbeatMs?: number
  backoffMinMs?: number
  backoffMaxMs?: number
  // Lets a test pair over plain http on any host.
  allowInsecure?: boolean
  log?: (message: string) => void
}

// Thrown when nothing was sent: the pair is offline or unknown. Definite, unlike a `LinkUnavailableError` after a send.
export class MeshUnreachableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MeshUnreachableError'
  }
}

type Current = { link: Link; generation: number }

type Cached = { at: number; rows: MeshListRow[] }

export class MeshService {
  #options: MeshServiceOptions
  #identity: GatewayIdentity
  #pairs: MeshPairStore
  #local: MeshLocal
  #dialers = new Map<string, Link>()
  #current = new Map<string, Current>()
  #generations = new Map<string, number>()
  #cache = new Map<string, Cached>()
  #inflight = new Map<string, Promise<MeshListRow[]>>()
  #wss = new WebSocketServer({ noServer: true, maxPayload: LINK_FRAME_MAX_BYTES })
  #timer: NodeJS.Timeout | undefined
  #closed = false
  #handshakes = new Map<WebSocket, string>()

  constructor(options: MeshServiceOptions) {
    this.#options = options
    this.#identity = options.identity
    this.#pairs = options.pairs
    this.#local = options.local
  }

  get identity(): GatewayIdentity {
    return this.#identity
  }

  start(): void {
    for (const pair of this.#pairs.list()) {
      this.#dial(pair)
    }
    this.#timer = setInterval(
      () => {
        for (const gatewayId of this.#current.keys()) {
          void this.reconcile(gatewayId)
        }
      },
      this.#options.reconcileMs ?? 5 * 60_000,
    )
    this.#timer.unref()
  }

  close(): void {
    this.#closed = true
    clearInterval(this.#timer)
    for (const dialer of this.#dialers.values()) {
      dialer.close()
    }
    this.#dialers.clear()
    for (const current of this.#current.values()) {
      current.link.close(1001, 'gateway closing')
    }
    this.#current.clear()
    for (const ws of this.#handshakes.keys()) {
      ws.terminate()
    }
    this.#handshakes.clear()
    this.#wss.close()
  }

  rename(name: unknown): GatewayIdentity {
    const next = readGatewayName(name)
    if (next === undefined) {
      throw new HttpError(400, 'name must be 1 to 64 characters')
    }
    this.#identity = this.#options.rename ? this.#options.rename(next) : { ...this.#identity, name: next }
    // A link already up said hello under the old name, so the new one goes over it; a link down says it on its next hello.
    for (const current of this.#current.values()) {
      current.link.send({ t: 'name', name: next })
    }
    return this.#identity
  }

  pairList(): MeshPairInfo[] {
    return this.#pairs.list().map((pair) => this.#info(pair))
  }

  pairName(gatewayId: string): string | undefined {
    return this.#pairs.get(gatewayId)?.name
  }

  online(gatewayId: string): boolean {
    return this.#current.has(gatewayId)
  }

  // The operator's half of pairing: the link's key is spent on the one join call and never stored.
  async pair(text: unknown): Promise<MeshPairInfo> {
    const parsed = typeof text === 'string' ? parsePairingLink(text) : null
    if (!parsed) {
      throw new HttpError(400, 'that is not a WorkerDeck pairing link (https://host/#pair=key)')
    }
    if (!this.#options.allowInsecure && !parsed.baseUrl.startsWith('https://') && !privateHost(parsed.baseUrl)) {
      throw new HttpError(400, 'a pairing link must be https, unless it names a loopback or tailnet address')
    }
    const own = this.#options.publicUrl?.()
    const body: MeshJoinRequest = { gatewayId: this.#identity.gatewayId, name: this.#identity.name, ...(own ? { url: own } : {}) }
    let res: Response
    try {
      res = await (this.#options.fetch ?? fetch)(`${parsed.baseUrl}${this.#base()}/mesh/join`, {
        method: 'POST',
        headers: { authorization: `Bearer ${parsed.key}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      })
    } catch (error) {
      throw new HttpError(502, `could not reach ${parsed.baseUrl}: ${error instanceof Error ? error.message : String(error)}`)
    }
    const answer = (await res.json().catch(() => ({}))) as Partial<MeshJoinResponse> & { error?: string }
    if (!res.ok) {
      throw new HttpError(res.status === 401 ? 401 : 502, `the other gateway refused to pair: ${answer.error ?? res.status}`)
    }
    const name = readGatewayName(answer.name)
    if (!isGatewayId(answer.gatewayId) || name === undefined || typeof answer.secret !== 'string' || answer.secret.length < 32) {
      throw new HttpError(502, 'the other gateway answered the pairing with something it cannot read')
    }
    if (answer.gatewayId === this.#identity.gatewayId) {
      throw new HttpError(409, 'that link names this gateway; pair with another one')
    }
    const pair: MeshPair = {
      gatewayId: answer.gatewayId,
      name,
      url: parsed.baseUrl,
      secret: answer.secret,
      pairedAt: Date.now(),
      dial: own === undefined || this.#identity.gatewayId < answer.gatewayId,
    }
    this.#replace(pair)
    return this.#info(pair)
  }

  // The far side of pairing, called with the pairing link's operator key.
  join(body: unknown): MeshJoinResponse {
    const request = (typeof body === 'object' && body !== null ? body : {}) as Partial<MeshJoinRequest>
    const name = readGatewayName(request.name)
    if (!isGatewayId(request.gatewayId) || name === undefined) {
      throw new HttpError(400, 'a join names the gateway: gatewayId and name')
    }
    if (request.gatewayId === this.#identity.gatewayId) {
      throw new HttpError(409, 'a gateway cannot pair with itself')
    }
    const url = typeof request.url === 'string' && /^https?:\/\//.test(request.url) ? request.url.replace(/\/+$/, '') : undefined
    const pair: MeshPair = {
      gatewayId: request.gatewayId,
      name,
      ...(url ? { url } : {}),
      secret: mintPairSecret(),
      pairedAt: Date.now(),
      dial: url !== undefined && this.#identity.gatewayId < request.gatewayId,
    }
    this.#replace(pair)
    return { gatewayId: this.#identity.gatewayId, name: this.#identity.name, secret: pair.secret }
  }

  unpair(gatewayId: string): boolean {
    const current = this.#current.get(gatewayId)
    current?.link.send({ t: 'unpair' })
    return this.#drop(gatewayId)
  }

  // A pair secret is a `mesh` principal: it opens `/v1/mesh` and nothing else.
  meshPrincipal(req: IncomingMessage): string | undefined {
    const gatewayId = req.headers[MESH_GATEWAY_HEADER]
    const secret = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '')?.[1]
    if (typeof gatewayId !== 'string' || secret === undefined) {
      return undefined
    }
    return this.#pairs.verify(gatewayId, secret)?.gatewayId
  }

  upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const gatewayId = this.meshPrincipal(req)
    if (!gatewayId || this.#closed) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      socket.destroy()
      return
    }
    const pair = this.#pairs.get(gatewayId)!
    this.#wss.handleUpgrade(req, socket, head, (ws) => this.#accepted(pair, ws))
  }

  // Throws `MeshUnreachableError` when nothing went out, `LinkUnavailableError` when the outcome is unknown (the link
  // dropped or the answer timed out after the send), and a plain `Error` with the far side's refusal.
  async request<T>(gatewayId: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
    const current = this.#current.get(gatewayId)
    if (!current) {
      throw new MeshUnreachableError(`${this.pairName(gatewayId) ?? gatewayId} is not connected`)
    }
    return await current.link.request<T>(method, params)
  }

  // Every live pair's `list`, each bounded by a short timeout and cached for a few seconds. Offline pairs answer nothing.
  async rows(): Promise<Array<{ gatewayId: string; name: string; rows: MeshListRow[] }>> {
    const ids = [...this.#current.keys()]
    return await Promise.all(
      ids.map(async (gatewayId) => ({ gatewayId, name: this.pairName(gatewayId) ?? gatewayId, rows: await this.#rowsOf(gatewayId) })),
    )
  }

  offlinePairs(): MeshPair[] {
    return this.#pairs.list().filter((pair) => !this.#current.has(pair.gatewayId))
  }

  pairs(): MeshPair[] {
    return this.#pairs.list()
  }

  invalidate(gatewayId?: string): void {
    if (gatewayId === undefined) {
      this.#cache.clear()
    } else {
      this.#cache.delete(gatewayId)
    }
  }

  // Asks the far side about every edge held with it; clears one only on an authoritative no, never on silence.
  async reconcile(gatewayId: string): Promise<void> {
    for (const edge of this.#local.edges(gatewayId)) {
      let answer: unknown
      try {
        answer = await this.request(gatewayId, 'isMember', { ...edge })
      } catch {
        return
      }
      if (answer === 'no' || answer === 'unknown-agent') {
        await this.#local
          .clearEdge(gatewayId, edge)
          .catch((error: unknown) => this.#log(`mesh: clearing a team edge with ${gatewayId} failed: ${String(error)}`))
      }
    }
  }

  async #rowsOf(gatewayId: string): Promise<MeshListRow[]> {
    const cached = this.#cache.get(gatewayId)
    if (cached && Date.now() - cached.at < (this.#options.listCacheMs ?? 3_000)) {
      return cached.rows
    }
    const running = this.#inflight.get(gatewayId)
    if (running) {
      return await running
    }
    const timeout = this.#options.listTimeoutMs ?? 1_500
    const work = (async () => {
      let timer: NodeJS.Timeout | undefined
      try {
        const answer = await Promise.race([
          this.request<unknown>(gatewayId, 'list'),
          new Promise<undefined>((resolve) => {
            timer = setTimeout(() => resolve(undefined), timeout)
          }),
        ])
        if (!Array.isArray(answer)) {
          return cached?.rows ?? []
        }
        const rows = answer.filter(isListRow)
        this.#cache.set(gatewayId, { at: Date.now(), rows })
        return rows
      } catch {
        return cached?.rows ?? []
      } finally {
        clearTimeout(timer)
        this.#inflight.delete(gatewayId)
      }
    })()
    this.#inflight.set(gatewayId, work)
    return await work
  }

  #replace(pair: MeshPair): void {
    if (this.#pairs.get(pair.gatewayId)) {
      this.#drop(pair.gatewayId)
    }
    this.#pairs.put(pair)
    this.#dial(pair)
  }

  #drop(gatewayId: string): boolean {
    for (const [ws, peer] of this.#handshakes) {
      if (peer === gatewayId) {
        ws.terminate()
        this.#handshakes.delete(ws)
      }
    }
    this.#dialers.get(gatewayId)?.close()
    this.#dialers.delete(gatewayId)
    const current = this.#current.get(gatewayId)
    this.#current.delete(gatewayId)
    current?.link.close(LINK_CLOSE.revoked, 'unpaired')
    this.#cache.delete(gatewayId)
    return this.#pairs.delete(gatewayId)
  }

  #dial(pair: MeshPair): void {
    if (!pair.dial || !pair.url || this.#closed) {
      return
    }
    const url = `${pair.url.replace(/^http/, 'ws')}${this.#base()}/mesh`
    let link: Link | undefined = undefined
    link = connectLink(
      {
        url,
        headers: { authorization: `Bearer ${pair.secret}`, [MESH_GATEWAY_HEADER]: this.#identity.gatewayId },
        heartbeatMs: this.#options.heartbeatMs,
        requestTimeoutMs: this.#options.requestTimeoutMs ?? 20_000,
        backoffMinMs: this.#options.backoffMinMs,
        backoffMaxMs: this.#options.backoffMaxMs,
        label: pair.name,
        log: this.#options.log,
      },
      {
        hello: () => ({ gatewayId: this.#identity.gatewayId, name: this.#identity.name, protocol: MESH_PROTOCOL }),
        welcome: (frame) => this.#rememberName(pair.gatewayId, frame.name),
        online: () => this.#install(pair.gatewayId, link!),
        offline: () => this.#uninstall(pair.gatewayId, link!),
        request: (frame) => this.#inbound(pair.gatewayId, link!, frame),
        frame: (frame) => this.#onFrame(pair.gatewayId, link!, frame),
      },
    )
    this.#dialers.set(pair.gatewayId, link)
  }

  #accepted(pair: MeshPair, ws: WebSocket): void {
    const gatewayId = pair.gatewayId
    this.#handshakes.set(ws, gatewayId)
    const timer = setTimeout(() => ws.close(LINK_CLOSE.timeout, 'no hello'), 10_000)
    ws.once('close', () => {
      clearTimeout(timer)
      this.#handshakes.delete(ws)
    })
    ws.once('message', (raw) => {
      clearTimeout(timer)
      this.#handshakes.delete(ws)
      const hello = decodeFrame(Array.isArray(raw) ? Buffer.concat(raw) : raw instanceof ArrayBuffer ? Buffer.from(raw) : raw)
      if (!hello || hello.t !== 'hello' || hello.gatewayId !== gatewayId) {
        ws.close(LINK_CLOSE.badHello, 'bad hello')
        return
      }
      if (hello.protocol !== MESH_PROTOCOL) {
        ws.close(LINK_CLOSE.versionMismatch, `mesh protocol ${MESH_PROTOCOL}`)
        return
      }
      if (!this.#pairs.verify(gatewayId, pair.secret) || this.#closed) {
        ws.close(LINK_CLOSE.revoked, 'not paired')
        return
      }
      this.#rememberName(gatewayId, hello.name)
      ws.send(encodeFrame({ t: 'welcome', gatewayId: this.#identity.gatewayId, name: this.#identity.name, protocol: MESH_PROTOCOL }))
      let link: Link | undefined = undefined
      link = acceptLink(
        ws,
        {
          request: (frame) => this.#inbound(gatewayId, link!, frame),
          frame: (frame) => this.#onFrame(gatewayId, link!, frame),
          offline: () => this.#uninstall(gatewayId, link!),
        },
        { heartbeatMs: this.#options.heartbeatMs, requestTimeoutMs: this.#options.requestTimeoutMs ?? 20_000 },
      )
      this.#install(gatewayId, link)
    })
  }

  // A second link for the same pair replaces the first; only the current one answers or changes state.
  #install(gatewayId: string, link: Link): void {
    const previous = this.#current.get(gatewayId)
    const generation = (this.#generations.get(gatewayId) ?? 0) + 1
    this.#generations.set(gatewayId, generation)
    this.#current.set(gatewayId, { link, generation })
    if (previous && previous.link !== link) {
      if (this.#dialers.get(gatewayId) === previous.link) {
        this.#dialers.delete(gatewayId)
      }
      previous.link.close(LINK_CLOSE.replaced, 'replaced by a newer link')
    }
    this.#cache.delete(gatewayId)
    this.#log(`mesh: linked with ${this.pairName(gatewayId) ?? gatewayId} (generation ${generation})`)
    void this.reconcile(gatewayId)
  }

  #uninstall(gatewayId: string, link: Link): void {
    if (this.#current.get(gatewayId)?.link === link) {
      this.#current.delete(gatewayId)
      this.#cache.delete(gatewayId)
    }
  }

  generation(gatewayId: string): number {
    return this.#current.get(gatewayId)?.generation ?? 0
  }

  async #inbound(gatewayId: string, link: Link, frame: LinkFrame & { id: string }): Promise<unknown> {
    if (this.#current.get(gatewayId)?.link !== link) {
      throw new Error('this link was replaced')
    }
    const generation = this.generation(gatewayId)
    const valid = () => this.#current.get(gatewayId)?.link === link && this.generation(gatewayId) === generation
    const { t, id: _id, ...params } = frame
    if (t === 'list') {
      return await this.#local.list(gatewayId)
    }
    return await this.#local.answer(gatewayId, t, params, valid)
  }

  #onFrame(gatewayId: string, link: Link, frame: LinkFrame): void {
    if (this.#current.get(gatewayId)?.link !== link) {
      return
    }
    if (frame.t === 'unpair') {
      this.#log(`mesh: ${this.pairName(gatewayId) ?? gatewayId} unpaired`)
      this.#drop(gatewayId)
    } else if (frame.t === 'name') {
      this.#rememberName(gatewayId, frame.name)
    }
  }

  #rememberName(gatewayId: string, raw: unknown): void {
    const name = readGatewayName(raw)
    const pair = this.#pairs.get(gatewayId)
    if (pair && name !== undefined && name !== pair.name) {
      this.#pairs.put({ ...pair, name })
      void this.#local
        .renamed?.(gatewayId, name)
        .catch((error: unknown) => this.#log(`mesh: renaming the team edges with ${gatewayId} failed: ${String(error)}`))
    }
  }

  #info(pair: MeshPair): MeshPairInfo {
    const state: MeshLinkState = this.#current.has(pair.gatewayId)
      ? 'online'
      : this.#dialers.get(pair.gatewayId)?.state() === 'connecting'
        ? 'connecting'
        : 'offline'
    return { gatewayId: pair.gatewayId, name: pair.name, ...(pair.url ? { url: pair.url } : {}), pairedAt: pair.pairedAt, link: state }
  }

  #base(): string {
    return this.#options.basePath ?? '/v1'
  }

  #log(message: string): void {
    this.#options.log?.(message)
  }
}

export function isUnknownOutcome(error: unknown): boolean {
  return error instanceof LinkUnavailableError
}

function isListRow(value: unknown): value is MeshListRow {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const session = (value as { session?: unknown }).session
  return typeof session === 'object' && session !== null && typeof (session as { id?: unknown }).id === 'string'
}

const TAILNET = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./

function privateHost(baseUrl: string): boolean {
  const host = baseUrl.replace(/^[a-z]+:\/\//, '').split(/[/:]/, 1)[0]!
  if (host === 'localhost') {
    return true
  }
  if (isIP(host) === 4) {
    return host.startsWith('127.') || TAILNET.test(host)
  }
  return baseUrl.includes('://[::1]')
}
