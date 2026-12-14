import { WebSocket, type RawData } from 'ws'

export const LINK_CLOSE = {
  badHello: 4400,
  unauthorized: 4401,
  revoked: 4403,
  versionMismatch: 4426,
  replaced: 4409,
  timeout: 4408,
} as const

export const LINK_FRAME_MAX_BYTES = 4 * 1024 * 1024

export type LinkFrame = { t: string; [key: string]: unknown }

export type LinkResponse = { t: 'res'; id: string; ok: true; result: unknown } | { t: 'res'; id: string; ok: false; error: string }

export type LinkState = 'connecting' | 'online' | 'offline' | 'stopped'

export type LinkHandlers = {
  // The hello frame's fields besides `t`, read on every dial.
  hello(): Record<string, unknown>
  welcome?(frame: LinkFrame): void
  // An inbound frame with an `id` is a request: its answer (or its throw) goes back as a `res`.
  request?(frame: LinkFrame & { id: string }): Promise<unknown>
  // Any other frame, once online.
  frame?(frame: LinkFrame): void
  online?(): void
  offline?(): void
}

export type LinkOptions = {
  url: string
  ca?: string | Buffer
  headers?: Record<string, string>
  heartbeatMs?: number
  requestTimeoutMs?: number
  backoffMinMs?: number
  backoffMaxMs?: number
  // Names the far end in log lines.
  label?: string
  log?: (message: string) => void
}

export type Link = {
  state(): LinkState
  // Counts welcomes: an answer from an earlier generation belongs to a connection that is gone.
  generation(): number
  request<T>(t: string, body?: Record<string, unknown>): Promise<T>
  send(frame: LinkFrame): void
  close(code?: number, reason?: string): void
}

export class LinkUnavailableError extends Error {
  constructor(message = 'the link is unavailable') {
    super(message)
    this.name = 'LinkUnavailableError'
  }
}

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }

const TERMINAL_CLOSES: ReadonlyMap<number, string> = new Map([
  [LINK_CLOSE.unauthorized, 'refused this key'],
  [LINK_CLOSE.revoked, 'does not know this gateway'],
  [LINK_CLOSE.versionMismatch, 'speaks a different wire version'],
  [LINK_CLOSE.badHello, 'refused the hello frame'],
])

export function encodeFrame(frame: LinkFrame | LinkResponse): string {
  return JSON.stringify(frame)
}

// Only the envelope is checked here; each side narrows the payload of the frames it accepts.
export function decodeFrame(raw: unknown): LinkFrame | undefined {
  const text = typeof raw === 'string' ? raw : raw instanceof Buffer ? raw.toString('utf8') : undefined
  if (text === undefined) {
    return undefined
  }
  try {
    const value: unknown = JSON.parse(text)
    if (typeof value !== 'object' || value === null || Array.isArray(value) || typeof (value as { t?: unknown }).t !== 'string') {
      return undefined
    }
    return value as LinkFrame
  } catch {
    return undefined
  }
}

function linkAge(ms: number): string {
  const seconds = Math.round(ms / 1000)
  return seconds < 120 ? `${seconds}s` : seconds < 7200 ? `${Math.round(seconds / 60)}m` : `${Math.round(seconds / 3600)}h`
}

// The dialing side of a long-lived WebSocket: hello until welcomed, ping heartbeat, request/response correlation by id,
// and reconnect with jittered backoff (the ceiling at once after a close the far end means as final).
export function connectLink(options: LinkOptions, handlers: LinkHandlers): Link {
  const heartbeatMs = options.heartbeatMs ?? 15_000
  const requestTimeoutMs = options.requestTimeoutMs ?? 10_000
  const backoffMin = options.backoffMinMs ?? 1_000
  const backoffMax = options.backoffMaxMs ?? 60_000
  const label = options.label ?? options.url
  const log = options.log ?? (() => {})

  let state: LinkState = 'connecting'
  let socket: WebSocket | undefined
  let attempt = 0
  let generation = 0
  let reconnectTimer: NodeJS.Timeout | undefined
  let heartbeatTimer: NodeJS.Timeout | undefined
  let lastHeard = 0
  let nextId = 0
  let lastTerminal: number | undefined
  let onlineAt = 0
  let silent = false
  const pending = new Map<string, Pending>()

  const sendFrame = (frame: LinkFrame | LinkResponse): void => {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(encodeFrame(frame))
    }
  }

  const failPending = (reason: string): void => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer)
      entry.reject(new LinkUnavailableError(reason))
      pending.delete(id)
    }
  }

  // The answer goes back on the socket the request came in on; a reconnect in between drops it, because the new
  // connection may reuse the id for a request of its own.
  const answer = async (id: string, work: () => Promise<unknown>): Promise<void> => {
    const origin = socket
    const reply = (frame: LinkResponse): void => {
      if (origin !== undefined && socket === origin && origin.readyState === WebSocket.OPEN) {
        origin.send(encodeFrame(frame))
      }
    }
    try {
      reply({ t: 'res', id, ok: true, result: (await work()) ?? null })
    } catch (error) {
      reply({ t: 'res', id, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }

  const onResponse = (frame: LinkFrame): void => {
    const id = typeof frame.id === 'string' ? frame.id : ''
    const entry = pending.get(id)
    if (!entry) {
      return
    }
    pending.delete(id)
    clearTimeout(entry.timer)
    if (frame.ok === true) {
      entry.resolve(frame.result)
    } else {
      entry.reject(new Error(typeof frame.error === 'string' ? frame.error : 'request failed'))
    }
  }

  const onFrame = (raw: RawData): void => {
    lastHeard = Date.now()
    const frame = decodeFrame(Array.isArray(raw) ? Buffer.concat(raw) : raw instanceof ArrayBuffer ? Buffer.from(raw) : raw)
    if (!frame) {
      return
    }
    if (frame.t === 'welcome') {
      if (state !== 'connecting') {
        return
      }
      state = 'online'
      generation += 1
      onlineAt = Date.now()
      attempt = 0
      lastTerminal = undefined
      log(`link: connected to ${label}`)
      handlers.welcome?.(frame)
      handlers.online?.()
      return
    }
    if (state !== 'online') {
      return
    }
    if (frame.t === 'res') {
      onResponse(frame)
      return
    }
    const request = handlers.request
    if (typeof frame.id === 'string') {
      const id = frame.id
      void answer(id, () => (request ? request(frame as LinkFrame & { id: string }) : Promise.reject(new Error(`unknown request: ${frame.t}`))))
      return
    }
    handlers.frame?.(frame)
  }

  const scheduleReconnect = (): void => {
    if (state === 'stopped') {
      return
    }
    attempt += 1
    const ceiling = lastTerminal !== undefined ? backoffMax : Math.min(backoffMax, backoffMin * 2 ** (attempt - 1))
    const delay = Math.round(ceiling / 2 + Math.random() * (ceiling / 2))
    reconnectTimer = setTimeout(dial, delay)
  }

  const onClose = (code: number, reason: string): void => {
    clearInterval(heartbeatTimer)
    heartbeatTimer = undefined
    socket = undefined
    failPending(`${label} is unavailable`)
    if (state === 'stopped') {
      return
    }
    const wasOnline = state === 'online'
    state = 'offline'
    if (wasOnline) {
      handlers.offline?.()
    }
    const terminal = TERMINAL_CLOSES.get(code)
    if (terminal) {
      if (lastTerminal !== code) {
        log(`link: ${label} ${terminal}${reason ? ` (${reason})` : ''}; retrying every ${Math.round(backoffMax / 1000)}s`)
      }
      lastTerminal = code
    } else if (wasOnline) {
      const why = silent ? ` after no traffic from ${label}` : reason ? ` ${reason}` : ''
      log(`link: connection to ${label} lost (${code}${why}) after ${linkAge(Date.now() - onlineAt)} online; reconnecting`)
    }
    silent = false
    scheduleReconnect()
  }

  function dial(): void {
    reconnectTimer = undefined
    if (state === 'stopped') {
      return
    }
    state = 'connecting'
    const ws = new WebSocket(options.url, { maxPayload: LINK_FRAME_MAX_BYTES, handshakeTimeout: requestTimeoutMs, ca: options.ca, headers: options.headers })
    socket = ws
    lastHeard = Date.now()
    ws.on('open', () => {
      sendFrame({ ...handlers.hello(), t: 'hello' })
      heartbeatTimer = setInterval(() => {
        if (Date.now() - lastHeard > heartbeatMs * 2 + 1_000) {
          silent = true
          ws.terminate()
          return
        }
        ws.ping()
      }, heartbeatMs)
    })
    ws.on('message', onFrame)
    ws.on('pong', () => {
      lastHeard = Date.now()
    })
    ws.on('ping', () => {
      lastHeard = Date.now()
    })
    ws.on('error', () => {})
    ws.on('close', (code, reason) => {
      if (socket === ws) {
        onClose(code, reason.toString('utf8'))
      }
    })
  }

  dial()

  return {
    state: () => state,
    generation: () => generation,
    request: <T>(t: string, body: Record<string, unknown> = {}): Promise<T> => {
      if (state !== 'online') {
        return Promise.reject(new LinkUnavailableError(`${label} is unavailable`))
      }
      const id = `g${++nextId}`
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new LinkUnavailableError(`${label} did not answer in time`))
        }, requestTimeoutMs)
        pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
        sendFrame({ ...body, t, id })
      })
    },
    send: (frame) => {
      if (state === 'online') {
        sendFrame(frame)
      }
    },
    close: (code = 1000, reason = 'gateway closing') => {
      state = 'stopped'
      clearTimeout(reconnectTimer)
      clearInterval(heartbeatTimer)
      heartbeatTimer = undefined
      failPending('link closed')
      socket?.close(code, reason)
      socket = undefined
    },
  }
}

export type AcceptedLinkOptions = {
  heartbeatMs?: number
  requestTimeoutMs?: number
}

// The accepting side of a link whose hello the caller has already authenticated and welcomed: the same correlation and
// heartbeat as `connectLink`, on a socket it never redials. `offline` runs once, on close.
export function acceptLink(ws: WebSocket, handlers: Pick<LinkHandlers, 'request' | 'frame' | 'offline'>, options: AcceptedLinkOptions = {}): Link {
  const heartbeatMs = options.heartbeatMs ?? 15_000
  const requestTimeoutMs = options.requestTimeoutMs ?? 10_000
  let state: LinkState = 'online'
  let nextId = 0
  let lastHeard = Date.now()
  const pending = new Map<string, Pending>()

  const sendFrame = (frame: LinkFrame | LinkResponse): void => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(encodeFrame(frame))
    }
  }

  const heartbeat = setInterval(() => {
    if (Date.now() - lastHeard > heartbeatMs * 2 + 1_000) {
      ws.terminate()
      return
    }
    ws.ping()
  }, heartbeatMs)

  const finish = (): void => {
    if (state !== 'online') {
      return
    }
    state = 'offline'
    clearInterval(heartbeat)
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer)
      entry.reject(new LinkUnavailableError('the link closed'))
      pending.delete(id)
    }
    handlers.offline?.()
  }

  const answer = async (frame: LinkFrame & { id: string }): Promise<void> => {
    try {
      if (!handlers.request) {
        throw new Error(`unknown request: ${frame.t}`)
      }
      sendFrame({ t: 'res', id: frame.id, ok: true, result: (await handlers.request(frame)) ?? null })
    } catch (error) {
      sendFrame({ t: 'res', id: frame.id, ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }

  ws.on('message', (raw: RawData) => {
    lastHeard = Date.now()
    const frame = decodeFrame(Array.isArray(raw) ? Buffer.concat(raw) : raw instanceof ArrayBuffer ? Buffer.from(raw) : raw)
    if (!frame || state !== 'online') {
      return
    }
    if (frame.t === 'res') {
      const entry = pending.get(typeof frame.id === 'string' ? frame.id : '')
      if (!entry) {
        return
      }
      pending.delete(frame.id as string)
      clearTimeout(entry.timer)
      if (frame.ok === true) {
        entry.resolve(frame.result)
      } else {
        entry.reject(new Error(typeof frame.error === 'string' ? frame.error : 'request failed'))
      }
      return
    }
    if (typeof frame.id === 'string') {
      void answer(frame as LinkFrame & { id: string })
      return
    }
    handlers.frame?.(frame)
  })
  ws.on('pong', () => {
    lastHeard = Date.now()
  })
  ws.on('ping', () => {
    lastHeard = Date.now()
  })
  ws.on('error', () => {})
  ws.on('close', finish)

  return {
    state: () => state,
    generation: () => 1,
    request: <T>(t: string, body: Record<string, unknown> = {}): Promise<T> => {
      if (state !== 'online') {
        return Promise.reject(new LinkUnavailableError('the link is unavailable'))
      }
      const id = `a${++nextId}`
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new LinkUnavailableError('the far gateway did not answer in time'))
        }, requestTimeoutMs)
        pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
        sendFrame({ ...body, t, id })
      })
    },
    send: (frame) => {
      if (state === 'online') {
        sendFrame(frame)
      }
    },
    close: (code = 1000, reason = 'gateway closing') => {
      finish()
      state = 'stopped'
      ws.close(code, reason)
    },
  }
}
