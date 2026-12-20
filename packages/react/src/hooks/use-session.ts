import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { WorkerDeckError } from '@workerdeck/client'
import type { WorkerDeckClient, SessionHandle } from '@workerdeck/client'
import { DEFAULT_PRICING, PROTOCOL_VERSION, mergePricing, sameAuthor, type MessageAuthor } from '@workerdeck/protocol'
import { addressKey } from '@workerdeck/protocol'
import type {
  AttachedFrame,
  ModelOption,
  PermissionMode,
  PricingTable,
  QuestionAnswer,
  SessionAddress,
  SessionEvent,
  ShellInfo,
} from '@workerdeck/protocol'
import {
  applyEvent,
  blockText,
  initialTranscriptState,
  hydrateShellOutput,
  hydrateShellRow,
  hydrateToolResult,
  seedFromSessionInfo,
  type TranscriptState,
} from '../lib/transcript.ts'
import {
  deleteTranscriptCache,
  hasTranscriptStore,
  loadPersistedTranscript,
  persistTranscript,
  readTranscriptCache,
  transcriptCacheKey,
  withinReadWait,
  writeTranscriptCache,
} from '../lib/transcript-cache.ts'
import { attachSeedToken, planAttach, shouldWriteParting } from '../lib/attach-plan.ts'
import { attachClock, attachTimingWanted, reportAttachTiming, type AttachTiming } from '../lib/attach-timing.ts'

type SeedAction = { type: 'transcript_seed'; state: TranscriptState }
type HydrateAction = { type: 'transcript_hydrate_result'; toolUseId: string; text: string }
type ShellRowAction = { type: 'transcript_hydrate_shell'; shellId: string; shell: ShellInfo | undefined }
type ShellOutputAction = { type: 'transcript_hydrate_shell_output'; shellId: string; text: string }
type BatchAction = { type: 'transcript_batch'; events: SessionEvent[] }

type TranscriptAction = SessionEvent | AttachedFrame | SeedAction | HydrateAction | ShellRowAction | ShellOutputAction | BatchAction

function reduce(state: TranscriptState, action: TranscriptAction): TranscriptState {
  if (action.type === 'transcript_seed') {
    return action.state
  }
  if (action.type === 'transcript_batch') {
    return action.events.reduce(applyEvent, state)
  }
  if (action.type === 'transcript_hydrate_result') {
    return hydrateToolResult(state, action.toolUseId, action.text)
  }
  if (action.type === 'transcript_hydrate_shell') {
    return hydrateShellRow(state, action.shellId, action.shell)
  }
  if (action.type === 'transcript_hydrate_shell_output') {
    return hydrateShellOutput(state, action.shellId, action.text)
  }
  return action.type === 'attached' ? seedFromSessionInfo(state, action.session) : applyEvent(state, action)
}

// `connecting` and `unreachable` are the same two states before any socket of this attach has opened.
export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'offline' | 'unreachable'

// Three failed attempts is ~3.5s of backoff - past a blip; the iOS client hardcodes the same threshold.
const OFFLINE_AFTER_ATTEMPTS = 3

export function initialReplayTarget(frame: AttachedFrame): number | undefined {
  return frame.replayingFrom === 0 && frame.session.lastSeq > 0 ? frame.session.lastSeq : undefined
}

export function staleAttach(frame: AttachedFrame, held: TranscriptState): boolean {
  if (frame.replayingFrom === 0 || held.lastSeq === 0) {
    return false
  }
  if (frame.session.lastSeq < held.lastSeq) {
    return true
  }
  if (frame.session.epoch !== undefined && held.session?.epoch !== undefined && frame.session.epoch !== held.session.epoch) {
    return true
  }
  return held.session !== undefined && frame.session.createdAt !== held.session.createdAt
}

export const REPLAY_HOLD_MAX_MS = 1500
export const REPLAY_BATCH_IDLE_MS = 100
export const PERSIST_INTERVAL_MS = 15_000
export const PERSIST_SETTLE_MS = 1_000

// `uncertain`: the gateway no longer knows whether an earlier attempt ran; the person decides before sending again.
export type UnsentPrompt = { text: string; uncertain?: true }

export type UseClaudeSessionOptions = {
  onProtocolError?: (message: string) => void
  // A prompt the gateway refused before the engine saw it: the text, for the composer to offer again.
  onUndeliveredPrompt?: (prompt: UnsentPrompt) => void
  cacheTranscript?: boolean
}

type PendingTiming = {
  handle: SessionHandle
  startedAt: number
  seededFrom?: AttachTiming['seededFrom']
  storeWaitMs?: number
  afterSeq: number
  timedOut: boolean
  openMs?: number
  attachedMs?: number
  replayedEvents?: number
}

export type UseClaudeSessionResult = {
  state: TranscriptState
  connected: boolean
  connection: ConnectionState
  replaying: boolean
  protocolMismatch?: number
  // The gateway offers `$` shell mode to this principal on this session. Falsy until the gateway says so.
  shell: boolean
  // Who the gateway takes this client to be; a user row by anyone else draws their name. Undefined before the attach or
  // on a gateway that names nobody.
  you?: MessageAuthor
  // The gateway's rate table, its own overrides merged over the bundled one, for every figure this client prices itself.
  pricing: PricingTable
  models: ModelOption[]
  effectiveModel?: string
  handle: SessionHandle | undefined
  send: (text: string, attachmentIds?: string[]) => void
  answerQuestion: SessionHandle['answerQuestion']
  approve: (requestId: string, updatedInput?: Record<string, unknown>) => void
  deny: (requestId: string, message?: string, interrupt?: boolean) => void
  interrupt: () => void
  // Ctrl+B: the running tool call returns at once and its task keeps going. No id moves every foreground task.
  backgroundTask: (toolUseId?: string) => void
  clearContext: () => void
  runShell: (command: string) => void
  setPermissionMode: (mode: PermissionMode) => void
  setModel: (model?: string) => void
  setEffort: (effort?: string) => void
  closeSession: () => void
  reconnectNow: () => void
  loadFullResult: (toolUseId: string) => Promise<boolean>
  // The artifact's text view, fetched for one expanded row. It never reaches the model: the two budgets never touch.
  loadShellOutput: (shellId: string) => Promise<boolean>
  // A `running` row is a claim from the event log, which can be older than the process. Fetched once per shell id.
  verifyShell: (shellId: string) => Promise<boolean>
  killShell: (shellId: string) => Promise<boolean>
  setShellAgentWrite: (shellId: string, enabled: boolean) => Promise<boolean>
  setShellKeepAwake: (shellId: string, enabled: boolean) => Promise<boolean>
}

export function useClaudeSession(
  client: WorkerDeckClient,
  target: string | SessionAddress | undefined,
  options?: UseClaudeSessionOptions,
): UseClaudeSessionResult {
  // A bare id is the current conversation; an address with `conversation` attaches that past one, read-only.
  const sessionId = typeof target === 'string' ? target : target?.id
  const conversation = typeof target === 'string' ? undefined : target?.conversation
  const cacheId =
    sessionId === undefined ? undefined : addressKey({ id: sessionId, ...(conversation === undefined ? {} : { conversation }) })
  const [state, dispatch] = useReducer(
    reduce,
    undefined,
    (): TranscriptState =>
      (options?.cacheTranscript !== false && cacheId !== undefined
        ? readTranscriptCache(transcriptCacheKey(client, cacheId))
        : undefined) ?? initialTranscriptState,
  )
  const [connection, setConnection] = useState<ConnectionState>('connecting')
  const [protocolMismatch, setProtocolMismatch] = useState<number | undefined>()
  const [shell, setShell] = useState(false)
  const [you, setYou] = useState<MessageAuthor | undefined>(undefined)
  const [unsentPrompts, setUnsentPrompts] = useState<UnsentPrompt[]>([])
  const dismissUnsent = useCallback(() => setUnsentPrompts([]), [])
  const [pricing, setPricing] = useState<PricingTable>(DEFAULT_PRICING)
  const [replayTarget, setReplayTarget] = useState<number | undefined>()
  const [resyncSeq, setResyncSeq] = useState(0)
  // Ref for the stable callbacks below; state so consumers of `handle` re-render when the socket opens or the session switches.
  const [handleState, setHandleState] = useState<SessionHandle | undefined>()
  const handleRef = useRef<SessionHandle | null>(null)
  const optionsRef = useRef(options)
  optionsRef.current = options
  const stateRef = useRef(state)
  stateRef.current = state
  const seededForRef = useRef(attachSeedToken(0, cacheId === undefined ? '' : transcriptCacheKey(client, cacheId)))
  const skipCacheRef = useRef(false)
  const timingRef = useRef<PendingTiming | undefined>(undefined)
  const persistNowRef = useRef<(() => void) | undefined>(undefined)

  useEffect(() => {
    if (!sessionId || cacheId === undefined) {
      return
    }
    const cache = optionsRef.current?.cacheTranscript !== false
    const key = transcriptCacheKey(client, cacheId)
    const skipCache = skipCacheRef.current
    const plan = planAttach({
      resyncSeq,
      key,
      seededFor: seededForRef.current,
      current: stateRef.current,
      cacheEnabled: cache,
      skipCache,
      warm: readTranscriptCache(key),
    })
    skipCacheRef.current = false
    if (plan.seed) {
      dispatch({ type: 'transcript_seed', state: plan.held })
      seededForRef.current = plan.seedToken
    }
    const startedAt = attachClock()
    let closed = false
    let teardown: (() => void) | undefined
    if (plan.afterSeq === undefined && cache && !skipCache && hasTranscriptStore()) {
      void withinReadWait(loadPersistedTranscript(key)).then((loaded) => {
        if (closed) {
          return
        }
        if (loaded && loaded.lastSeq > 0) {
          dispatch({ type: 'transcript_seed', state: loaded })
          stateRef.current = loaded
          teardown = connect(loaded.lastSeq, 'store')
          return
        }
        teardown = connect(undefined, undefined)
      })
    } else {
      teardown = connect(plan.afterSeq, plan.afterSeq === undefined ? undefined : 'memory')
    }
    return () => {
      closed = true
      teardown?.()
      setConnection('connecting')
      setProtocolMismatch(undefined)
      setShell(false)
      setUnsentPrompts([])
      setReplayTarget(undefined)
      const parting = stateRef.current
      if (shouldWriteParting({ cacheEnabled: cache, skipCache: skipCacheRef.current, parting }) && parting.session?.id === sessionId) {
        writeTranscriptCache(key, parting)
        void persistTranscript(key, parting)
      }
    }

    function connect(afterSeq: number | undefined, seededFrom: AttachTiming['seededFrom']): () => void {
      const handle = client.attach(sessionId!, {
        truncateResults: true,
        imageRefs: true,
        slim: true,
        batch: true,
        ...(afterSeq === undefined ? {} : { afterSeq }),
        ...(conversation === undefined ? {} : { conversation }),
      })
      handleRef.current = handle
      setHandleState(handle)
      const timing: PendingTiming | undefined = attachTimingWanted()
        ? {
            handle,
            startedAt,
            ...(seededFrom === undefined ? {} : { seededFrom }),
            ...(seededFrom === 'store' ? { storeWaitMs: attachClock() - startedAt } : {}),
            afterSeq: afterSeq ?? 0,
            timedOut: false,
          }
        : undefined
      timingRef.current = timing
      let batch: SessionEvent[] = []
      let batchUntil = 0
      let batchTimer: ReturnType<typeof setTimeout> | undefined
      const flush = () => {
        clearTimeout(batchTimer)
        batchTimer = undefined
        batchUntil = 0
        if (batch.length > 0) {
          dispatch({ type: 'transcript_batch', events: batch })
          batch = []
        }
      }
      const offEvent = handle.on('event', (event: SessionEvent) => {
        if (batchUntil === 0) {
          dispatch(event)
          return
        }
        batch.push(event)
        if (event.seq >= batchUntil) {
          flush()
          return
        }
        clearTimeout(batchTimer)
        batchTimer = setTimeout(flush, REPLAY_BATCH_IDLE_MS)
      })
      const offAttached = handle.on('attached', (frame: AttachedFrame) => {
        flush()
        if (staleAttach(frame, stateRef.current)) {
          offEvent()
          deleteTranscriptCache(key)
          skipCacheRef.current = true
          setResyncSeq((n) => n + 1)
          return
        }
        dispatch(frame)
        if (timing && timing.attachedMs === undefined) {
          timing.attachedMs = attachClock() - timing.startedAt
          timing.replayedEvents = Math.max(0, frame.session.lastSeq - frame.replayingFrom)
        }
        batchUntil = frame.session.lastSeq > frame.replayingFrom ? frame.session.lastSeq : 0
        setReplayTarget(initialReplayTarget(frame))
        setProtocolMismatch(frame.protocolVersion === PROTOCOL_VERSION ? undefined : frame.protocolVersion)
        setShell(frame.shell === true)
        setYou((current) => (sameAuthor(current, frame.you) ? current : frame.you))
        setPricing(mergePricing(frame.pricingOverrides).pricing)
      })
      const offConn = handle.on('connectionChange', (open: boolean) => {
        if (open && timing && timing.openMs === undefined) {
          timing.openMs = attachClock() - timing.startedAt
        }
        setConnection(open ? 'live' : 'reconnecting')
      })
      const offRetry = handle.on('reconnectAttempt', (attempts: number) => {
        const down = attempts >= OFFLINE_AFTER_ATTEMPTS
        setConnection(handle.everConnected ? (down ? 'offline' : 'reconnecting') : down ? 'unreachable' : 'connecting')
      })
      const offProtocolError = handle.on('protocolError', (message: string) => {
        optionsRef.current?.onProtocolError?.(message)
      })
      const offStale = handle.on('undeliveredPrompt', ({ text, uncertain }) => {
        const prompt: UnsentPrompt = uncertain ? { text, uncertain } : { text }
        setUnsentPrompts((held) => [...held, prompt])
        optionsRef.current?.onUndeliveredPrompt?.(prompt)
      })
      return () => {
        clearTimeout(batchTimer)
        batch = []
        offEvent()
        offAttached()
        offConn()
        offRetry()
        offProtocolError()
        offStale()
        handle.detach()
        timingRef.current = undefined
        handleRef.current = null
        setHandleState(undefined)
      }
    }
  }, [client, sessionId, conversation, resyncSeq])

  useEffect(() => {
    if (!sessionId || cacheId === undefined || optionsRef.current?.cacheTranscript === false || !hasTranscriptStore()) {
      return
    }
    const key = transcriptCacheKey(client, cacheId)
    let savedSeq = -1
    const save = () => {
      const current = stateRef.current
      if (current.lastSeq === savedSeq || current.session?.id !== sessionId) {
        return
      }
      if (!shouldWriteParting({ cacheEnabled: true, skipCache: skipCacheRef.current, parting: current })) {
        return
      }
      savedSeq = current.lastSeq
      void persistTranscript(key, current)
    }
    persistNowRef.current = save
    const timer = setInterval(save, PERSIST_INTERVAL_MS)
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        save()
      }
    }
    const page = typeof window === 'undefined' ? undefined : window
    page?.addEventListener('pagehide', save)
    page?.document.addEventListener('visibilitychange', onVisibility)
    return () => {
      persistNowRef.current = undefined
      clearInterval(timer)
      page?.removeEventListener('pagehide', save)
      page?.document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [client, sessionId, cacheId])

  useEffect(() => {
    if (replayTarget === undefined) {
      return
    }
    const timer = setTimeout(() => {
      if (timingRef.current) {
        timingRef.current.timedOut = true
      }
      setReplayTarget(undefined)
    }, REPLAY_HOLD_MAX_MS)
    return () => clearTimeout(timer)
  }, [replayTarget])
  useEffect(() => {
    if (replayTarget !== undefined && state.lastSeq >= replayTarget) {
      setReplayTarget(undefined)
    }
  }, [replayTarget, state.lastSeq])

  const models = useProfileModelFallback(client, sessionId, state)

  const connected = connection === 'live'
  // Derived at render, not in an effect, so the reveal lands in the same commit as the replay's final event - an effect is one visible frame late.
  const replaying = replayTarget !== undefined && state.lastSeq < replayTarget
  const reconnectNow = useCallback(() => handleRef.current?.reconnectNow(), [])

  // A write started from `pagehide` rarely lands before the page is gone, so the first copy is taken once the replay is in.
  useEffect(() => {
    if (!connected || replaying) {
      return
    }
    const timer = setTimeout(() => persistNowRef.current?.(), PERSIST_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [connected, replaying])

  useEffect(() => {
    const timing = timingRef.current
    if (!timing || timing.attachedMs === undefined || replaying || !sessionId) {
      return
    }
    timingRef.current = undefined
    reportAttachTiming({
      sessionId,
      ...(conversation === undefined ? {} : { conversation }),
      seeded: timing.seededFrom !== undefined,
      ...(timing.seededFrom === undefined ? {} : { seededFrom: timing.seededFrom }),
      ...(timing.storeWaitMs === undefined ? {} : { storeWaitMs: timing.storeWaitMs }),
      afterSeq: timing.afterSeq,
      replayedEvents: timing.replayedEvents ?? 0,
      ...(timing.openMs === undefined ? {} : { openMs: timing.openMs }),
      attachedMs: timing.attachedMs,
      revealMs: attachClock() - timing.startedAt,
      timedOut: timing.timedOut,
      ...timing.handle.received,
    })
  }, [replaying, state, sessionId, conversation])

  const loadFullResult = useCallback(
    async (toolUseId: string): Promise<boolean> => {
      if (!sessionId) {
        return false
      }
      const item = stateRef.current.items.find((candidate) => candidate.kind === 'tool_call' && candidate.id === toolUseId)
      const result = item?.kind === 'tool_call' ? item.result : undefined
      if (!result?.truncated || result.sourceSeq === undefined) {
        return false
      }
      try {
        const full = await client.toolResult(sessionId, result.sourceSeq, toolUseId)
        dispatch({ type: 'transcript_hydrate_result', toolUseId, text: blockText(full.content) })
        return true
      } catch {
        return false
      }
    },
    [client, sessionId],
  )

  const verifiedRef = useRef(new Set<string>())
  useEffect(() => {
    verifiedRef.current = new Set<string>()
  }, [sessionId])

  const loadShellOutput = useCallback(
    async (shellId: string): Promise<boolean> => {
      if (!sessionId) {
        return false
      }
      try {
        const text = await client.shellOutput(sessionId, shellId, { view: 'text' })
        dispatch({ type: 'transcript_hydrate_shell_output', shellId, text })
        return true
      } catch (error) {
        if (isNotFound(error)) {
          dispatch({ type: 'transcript_hydrate_shell', shellId, shell: undefined })
        }
        return false
      }
    },
    [client, sessionId],
  )

  const verifyShell = useCallback(
    async (shellId: string): Promise<boolean> => {
      const verified = verifiedRef.current
      if (!sessionId || verified.has(shellId)) {
        return false
      }
      verified.add(shellId)
      try {
        const record = await client.getShell(sessionId, shellId)
        dispatch({ type: 'transcript_hydrate_shell', shellId, shell: record })
        return true
      } catch (error) {
        if (isNotFound(error)) {
          dispatch({ type: 'transcript_hydrate_shell', shellId, shell: undefined })
        } else {
          verified.delete(shellId)
        }
        return false
      }
    },
    [client, sessionId],
  )

  const killShell = useCallback(
    async (shellId: string): Promise<boolean> => {
      if (!sessionId) {
        return false
      }
      try {
        const record = await client.killShell(sessionId, shellId)
        dispatch({ type: 'transcript_hydrate_shell', shellId, shell: record })
        return true
      } catch {
        return false
      }
    },
    [client, sessionId],
  )

  const setShellAgentWrite = useCallback(
    async (shellId: string, enabled: boolean): Promise<boolean> => {
      if (!sessionId) {
        return false
      }
      try {
        const record = await client.setShellAgentWrite(sessionId, shellId, enabled)
        dispatch({ type: 'transcript_hydrate_shell', shellId, shell: record })
        return true
      } catch {
        return false
      }
    },
    [client, sessionId],
  )

  const setShellKeepAwake = useCallback(
    async (shellId: string, enabled: boolean): Promise<boolean> => {
      if (!sessionId) {
        return false
      }
      try {
        const record = await client.setShellKeepAwake(sessionId, shellId, enabled)
        dispatch({ type: 'transcript_hydrate_shell', shellId, shell: record })
        return true
      } catch {
        return false
      }
    },
    [client, sessionId],
  )

  const actions = useMemo(
    () => ({
      send: (text: string, attachmentIds?: string[]) => handleRef.current?.send(text, attachmentIds),
      answerQuestion: (id: string, answer: QuestionAnswer) => handleRef.current?.answerQuestion(id, answer),
      approve: (requestId: string, updatedInput?: Record<string, unknown>) => handleRef.current?.approve(requestId, updatedInput),
      deny: (requestId: string, message?: string, interrupt?: boolean) => handleRef.current?.deny(requestId, message, interrupt),
      interrupt: () => handleRef.current?.interrupt(),
      backgroundTask: (toolUseId?: string) => handleRef.current?.backgroundTask(toolUseId),
      clearContext: () => handleRef.current?.clearContext(),
      runShell: (command: string) => handleRef.current?.runShell(command),
      setPermissionMode: (mode: PermissionMode) => handleRef.current?.setPermissionMode(mode),
      setModel: (model?: string) => handleRef.current?.setModel(model),
      setEffort: (effort?: string) => handleRef.current?.setEffort(effort),
      closeSession: () => handleRef.current?.closeSession(),
    }),
    [],
  )

  return useMemo(
    () => ({
      state,
      connected,
      connection,
      replaying,
      protocolMismatch,
      unsentPrompts,
      dismissUnsent,
      shell,
      you,
      pricing,
      models,
      effectiveModel: state.model ?? state.defaultModel,
      handle: handleState,
      ...actions,
      reconnectNow,
      loadFullResult,
      loadShellOutput,
      verifyShell,
      killShell,
      setShellAgentWrite,
      setShellKeepAwake,
    }),
    [
      state,
      connected,
      connection,
      replaying,
      protocolMismatch,
      unsentPrompts,
      dismissUnsent,
      shell,
      you,
      pricing,
      models,
      handleState,
      actions,
      reconnectNow,
      loadFullResult,
      loadShellOutput,
      verifyShell,
      killShell,
      setShellAgentWrite,
      setShellKeepAwake,
    ],
  )
}

function isNotFound(error: unknown): boolean {
  return error instanceof WorkerDeckError && error.status === 404
}

function useProfileModelFallback(client: WorkerDeckClient, sessionId: string | undefined, state: TranscriptState): ModelOption[] {
  const [catalog, setCatalog] = useState<ModelOption[]>([])
  const profile = state.session?.profile
  const reported = state.models
  const hasReported = !!reported?.length

  useEffect(() => setCatalog([]), [sessionId])

  useEffect(() => {
    if (!profile || hasReported) {
      return
    }
    let cancelled = false
    client
      .listProfiles()
      .then((response) => {
        if (!cancelled) {
          setCatalog(response.profiles.find((p) => p.name === profile)?.models ?? [])
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [client, profile, hasReported])

  return hasReported ? reported : catalog
}
