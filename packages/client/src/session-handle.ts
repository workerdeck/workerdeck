import type {
  AttachedFrame,
  ClientFrame,
  PermissionMode,
  PresenceFrame,
  PresenceCommand,
  QuestionAnswer,
  ReactionChange,
  ReactionsFrame,
  SetGoalRequest,
  ServerFrame,
  SessionEvent,
  ShellInfo,
} from '@workerdeck/protocol'
import { chunkShellInput, TYPING_LENGTH_MAX } from '@workerdeck/protocol'
import { Emitter, reconnectDelay, type Listener } from './lib/emitter.ts'
import type { WorkerDeckClient } from './index.ts'

export type AttachOptions = {
  afterSeq?: number
  reconnect?: boolean
  truncateResults?: boolean
  imageRefs?: boolean
  slim?: boolean
  // Replayed history arrives in `events` frames of many events each; live events stay one `event` frame each.
  batch?: boolean
  // A past conversation of the session: a read-only socket that never moves the client's conversation token.
  conversation?: number
}

export type SessionHandleEvents = {
  attached: AttachedFrame
  presenceEnded: undefined
  reactions: ReactionsFrame
  presence: PresenceFrame
  promptSent: undefined
  event: SessionEvent
  protocolError: string
  connectionChange: boolean
  reconnectAttempt: number
  shellAttached: { shellId: string; shell: ShellInfo; cols: number; rows: number; scrollback: string }
  shellOutput: { shellId: string; data: string }
  shellDetached: { shellId: string; reason: string }
  promptDelivered: { clientId: string }
  // A prompt the gateway refused before the engine saw it (its conversation ended, a rotation was in flight): the sender's to resubmit.
  // `uncertain`: refused now, but whether an earlier attempt ran is no longer known.
  undeliveredPrompt: { clientId: string; text: string; attachmentIds?: string[]; uncertain?: true }
}

export class SessionHandle {
  readonly sessionId: string
  #client: WorkerDeckClient
  #options: Required<Pick<AttachOptions, 'reconnect'>> & AttachOptions
  #ws: WebSocket | undefined
  #events = new Emitter<SessionHandleEvents>()
  #lastSeq: number
  #closed = false
  #retries = 0
  #outbox: Array<{ frame: ClientFrame; clientId?: string }> = []
  #unacked = new Map<string, string>()
  #everConnected = false
  #attachedHere = false
  #presenceKey?: string
  #presence?: PresenceFrame
  #canReact = false
  #reactions?: ReactionsFrame
  #prompts = 0
  // The conversation new commands are written for. Stamped onto a command when it is created and never rewritten, so a
  // resend after a reconnect still names the conversation it was meant for and is refused if that one has ended.
  #conversation: number | undefined
  readonly #nonce = Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
  #connectTimer: ReturnType<typeof setTimeout> | undefined
  #received = { frames: 0, chars: 0 }

  constructor(client: WorkerDeckClient, sessionId: string, options: AttachOptions = {}) {
    this.#client = client
    this.sessionId = sessionId
    this.#options = { reconnect: true, ...options }
    this.#lastSeq = options.afterSeq ?? 0
    this.#conversation = options.conversation ?? client.conversationOf(sessionId)
    // Deferred a tick so a same-tick detach (React StrictMode's dev mount) never closes a WebSocket mid-upgrade, which breaks proxies.
    this.#connectTimer = setTimeout(() => this.#connect(), 0)
  }

  get lastSeq(): number {
    return this.#lastSeq
  }

  // False until a socket has opened once: a failing first attach never reached the gateway at all.
  get everConnected(): boolean {
    return this.#everConnected
  }

  // Every frame this handle has received, across reconnects, as decoded text (before JSON.parse).
  get received(): { frames: number; chars: number } {
    return { ...this.#received }
  }

  on<K extends keyof SessionHandleEvents>(kind: K, listener: Listener<SessionHandleEvents[K]>): () => void {
    return this.#events.on(kind, listener)
  }

  get presenceKey(): string | undefined {
    return this.#presenceKey
  }

  get presence(): PresenceFrame | undefined {
    return this.#presence
  }

  get reactions(): ReactionsFrame | undefined {
    return this.#reactions
  }

  get canReact(): boolean {
    return this.#canReact
  }

  async setReaction(change: ReactionChange): Promise<void> {
    const ws = this.#ws
    if (!ws || ws.readyState !== 1 || !this.#canReact || !this.#presenceKey || this.#conversation === undefined) {
      throw new Error('reactions unavailable')
    }
    const frame = await this.#client.setReaction(this.sessionId, { ...change, expectedSelfKey: this.#presenceKey }, this.#conversation)
    if (this.#ws === ws) {
      this.#acceptReactions(frame, true)
    }
  }

  #acceptReactions(frame: ReactionsFrame, response = false): void {
    if (!this.#canReact || frame.conversation !== this.#conversation || frame.type !== 'reactions') {
      return
    }
    const revision = this.#reactions?.revision
    if (revision !== undefined && (revision > frame.revision || (response && revision === frame.revision))) {
      return
    }
    this.#reactions = frame
    this.#events.emit('reactions', frame)
  }

  setViewing(focused: boolean): void {
    if (typeof focused === 'boolean') {
      this.#hint({ type: 'presence', focused })
    }
  }

  typing(length: number): void {
    if (Number.isInteger(length) && length >= 0 && length <= TYPING_LENGTH_MAX) {
      this.#hint({ type: 'typing', length })
    }
  }

  #hint(frame: PresenceCommand): void {
    if (this.#presenceKey && this.#conversation !== undefined && this.#ws?.readyState === 1) {
      this.#ws.send(JSON.stringify({ ...frame, generation: this.#conversation }))
    }
  }

  send(text: string, attachmentIds?: string[]): void {
    this.#events.emit('promptSent', undefined)
    const clientId = `${this.#nonce}.${++this.#prompts}`
    this.#sendFrame(
      {
        type: 'user_message',
        text,
        attachmentIds: attachmentIds?.length ? attachmentIds : undefined,
        clientId,
      },
      clientId,
    )
  }

  answerQuestion(id: string, answer: QuestionAnswer): void {
    this.#sendFrame({ type: 'answer_question', id, answer })
  }

  approve(requestId: string, updatedInput?: Record<string, unknown>): void {
    this.#sendFrame({ type: 'permission_decision', requestId, behavior: 'allow', updatedInput })
  }

  deny(requestId: string, message?: string, interrupt?: boolean): void {
    this.#sendFrame({ type: 'permission_decision', requestId, behavior: 'deny', message, interrupt })
  }

  interrupt(): void {
    this.#sendFrame({ type: 'interrupt' })
  }

  sleep(): void {
    this.#sendFrame({ type: 'sleep' })
  }

  backgroundTask(toolUseId?: string): void {
    this.#sendFrame({ type: 'background_task', toolUseId })
  }

  runShell(command: string): void {
    this.#sendFrame({ type: 'shell_command', command })
  }

  attachShell(shellId: string, size: { cols: number; rows: number }): void {
    this.#sendFrame({ type: 'shell_attach', shellId, cols: size.cols, rows: size.rows })
  }

  writeShell(shellId: string, data: string): void {
    for (const chunk of chunkShellInput(data)) {
      this.#sendFrame({ type: 'shell_input', shellId, data: chunk })
    }
  }

  resizeShell(shellId: string, size: { cols: number; rows: number }): void {
    this.#sendFrame({ type: 'shell_resize', shellId, cols: size.cols, rows: size.rows })
  }

  detachShell(shellId: string): void {
    this.#sendFrame({ type: 'shell_detach', shellId })
  }

  clearContext(): void {
    this.#sendFrame({ type: 'clear_context' })
  }

  setPermissionMode(mode: PermissionMode): void {
    this.#sendFrame({ type: 'set_permission_mode', mode })
  }

  setModel(model?: string): void {
    this.#sendFrame({ type: 'set_model', model })
  }

  setEffort(effort?: string): void {
    this.#sendFrame({ type: 'set_effort', effort })
  }

  setGoal(goal: SetGoalRequest): void {
    this.#sendFrame({ type: 'set_goal', ...goal })
  }

  clearGoal(): void {
    this.#sendFrame({ type: 'clear_goal' })
  }

  pauseGoal(paused: boolean): void {
    this.#sendFrame({ type: 'pause_goal', paused })
  }

  closeSession(): void {
    this.#sendFrame({ type: 'close' })
    this.detach()
  }

  // Skips the backoff wait only: a socket still in its handshake is left to finish, never doubled.
  reconnectNow(): void {
    const state = this.#ws?.readyState
    if (this.#closed || state === 1) {
      return
    }
    this.#retries = 0
    this.#events.emit('reconnectAttempt', 0)
    if (state === 0) {
      return
    }
    clearTimeout(this.#connectTimer)
    this.#connect()
  }

  #endPresence(): void {
    this.#canReact = false
    this.#reactions = undefined
    if (this.#presenceKey) {
      this.#presenceKey = undefined
      this.#presence = undefined
      this.#events.emit('presenceEnded', undefined)
    }
  }
  detach(): void {
    this.#endPresence()
    this.#closed = true
    clearTimeout(this.#connectTimer)
    this.#ws?.close()
    this.#ws = undefined
  }

  get conversation(): number | undefined {
    return this.#conversation
  }

  #sendFrame(frame: ClientFrame, clientId?: string): void {
    const stamped = this.#conversation === undefined ? frame : { ...frame, generation: this.#conversation }
    // readyState 1 === OPEN (avoid touching the WebSocket global; impl may be injected). A frame with no conversation
    // yet waits for the attach that names one.
    if (this.#ws && this.#ws.readyState === 1 && (this.#attachedHere || stamped.generation !== undefined)) {
      this.#transmit(this.#ws, JSON.stringify(stamped), clientId)
    } else {
      this.#outbox.push({ frame: stamped, clientId })
    }
  }

  #flushOutbox(ws: WebSocket): void {
    for (const { frame, clientId } of this.#outbox.splice(0)) {
      const stamped =
        frame.generation === undefined && this.#conversation !== undefined ? { ...frame, generation: this.#conversation } : frame
      this.#transmit(ws, JSON.stringify(stamped), clientId)
    }
  }

  // A prompt stays until the gateway acks it, so a drop before the ack resends it on the next socket.
  #transmit(ws: WebSocket, payload: string, clientId: string | undefined): void {
    ws.send(payload)
    if (clientId) {
      this.#unacked.set(clientId, payload)
    }
  }

  #acceptEvent(event: SessionEvent): void {
    if (
      this.#options.conversation === undefined &&
      (event.type === 'session_closed' || (event.type === 'status_changed' && (event.status === 'closed' || event.status === 'failed')))
    ) {
      this.#endPresence()
    }
    if (event.seq <= this.#lastSeq) {
      return
    }
    this.#lastSeq = event.seq
    this.#events.emit('event', event)
  }

  #connect(): void {
    if (this.#closed) {
      return
    }
    const { truncateResults, imageRefs, slim, batch } = this.#options
    const ws = this.#client.openSocket(this.sessionId, this.#lastSeq, {
      truncateResults,
      imageRefs,
      slim,
      batch,
      conversation: this.#options.conversation,
    })
    this.#ws = ws
    let opened = false
    ws.onopen = () => {
      opened = true
      this.#everConnected = true
      this.#retries = 0
      this.#events.emit('connectionChange', true)
      this.#attachedHere = false
      const resend = [...this.#unacked]
      this.#unacked.clear()
      for (const [clientId, payload] of resend) {
        this.#transmit(ws, payload, clientId)
      }
      if (this.#outbox.every(({ frame }) => frame.generation !== undefined)) {
        this.#flushOutbox(ws)
      }
    }
    ws.onmessage = (msg: MessageEvent) => {
      if (this.#closed || this.#ws !== ws) {
        return
      }
      const text = String(msg.data)
      this.#received.frames += 1
      this.#received.chars += text.length
      const frame = JSON.parse(text) as ServerFrame
      if (frame.type === 'attached') {
        this.#attachedHere = true
        const conversation = (frame.session as Partial<AttachedFrame['session']> | undefined)?.conversation
        if (conversation !== undefined && this.#options.conversation === undefined) {
          this.#conversation = conversation
          this.#client.noteConversation(this.sessionId, conversation)
        }
        this.#presenceKey = this.#options.conversation === undefined && conversation !== undefined ? frame.presence?.selfKey : undefined
        this.#presence = undefined
        this.#canReact = !!this.#presenceKey && frame.presence?.reactions === true
        this.#reactions =
          this.#options.conversation !== undefined && frame.reactions?.conversation === this.#options.conversation
            ? frame.reactions
            : undefined
        this.#flushOutbox(ws)
        this.#events.emit('attached', frame)
      } else if (frame.type === 'reactions') {
        this.#acceptReactions(frame)
      } else if (frame.type === 'presence') {
        if (this.#presenceKey && frame.conversation === this.#conversation) {
          if (frame.ended) {
            this.#endPresence()
            return
          }
          this.#presence = frame
          this.#events.emit('presence', frame)
        }
      } else if (frame.type === 'event') {
        this.#acceptEvent(frame.event)
      } else if (frame.type === 'events') {
        for (const event of frame.events) {
          if (this.#closed || this.#ws !== ws) {
            return
          }
          this.#acceptEvent(event)
        }
      } else if (frame.type === 'shell_attached') {
        this.#events.emit('shellAttached', {
          shellId: frame.shellId,
          shell: frame.shell,
          cols: frame.cols,
          rows: frame.rows,
          scrollback: frame.scrollback,
        })
      } else if (frame.type === 'shell_output') {
        this.#events.emit('shellOutput', { shellId: frame.shellId, data: frame.data })
      } else if (frame.type === 'shell_detached') {
        this.#events.emit('shellDetached', { shellId: frame.shellId, reason: frame.reason })
      } else if (frame.type === 'ack') {
        const payload = this.#unacked.get(frame.clientId)
        this.#unacked.delete(frame.clientId)
        if ((frame.notDelivered || frame.uncertain) && payload !== undefined) {
          const sent = JSON.parse(payload) as Extract<ClientFrame, { type: 'user_message' }>
          this.#events.emit('undeliveredPrompt', {
            clientId: frame.clientId,
            text: sent.text,
            ...(sent.attachmentIds ? { attachmentIds: sent.attachmentIds } : {}),
            ...(frame.uncertain ? { uncertain: true as const } : {}),
          })
        } else if (payload !== undefined) {
          this.#events.emit('promptDelivered', { clientId: frame.clientId })
        }
      } else if (frame.type === 'protocol_error') {
        this.#events.emit('protocolError', frame.message)
      }
    }
    let ended = false
    const end = (): void => {
      if (ended) {
        return
      }
      ended = true
      this.#canReact = false
      this.#reactions = undefined
      this.#presenceKey = undefined
      this.#presence = undefined
      if (opened) {
        this.#events.emit('connectionChange', false)
      }
      if (this.#closed || !this.#options.reconnect) {
        return
      }
      const delay = reconnectDelay(this.#retries++)
      this.#events.emit('reconnectAttempt', this.#retries)
      this.#connectTimer = setTimeout(() => this.#connect(), delay)
    }
    ws.onclose = end
    // Node 22's WebSocket fires only error, never close, when the handshake fails.
    ws.onerror = () => {
      if (!opened) {
        end()
      }
    }
  }
}
