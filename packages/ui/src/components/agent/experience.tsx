import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  authorKey,
  isPeerSendTool,
  sameAuthor,
  sessionState,
  type MessageAuthor,
  type PermissionRequest,
  type SessionActivity,
  type SessionInfo,
  type SessionRow,
} from '@workerdeck/protocol'
import type { SessionHandle } from '@workerdeck/client'
import type { TranscriptItem, TranscriptState } from '@workerdeck/react'
import { agentStatus, type AgentStatus } from '../../lib/agent-status.ts'
import { toolInputPreview } from '../../lib/format.ts'
import { agentHue, nameHue, personHue } from '../../lib/identity-hue.ts'
import { watchActivity, watchFreshAllows } from '../../lib/live-watch.ts'
import { identityColor, reducedMotion } from '../../lib/reduced-motion.ts'
import { useTicker } from '../terminal/items.tsx'
import { PersonTile } from './person-picture.tsx'
import { AgentAvatar } from './AgentAvatar.tsx'
import type { TranscriptLane } from './TranscriptRows.tsx'
import { answeredCalls, type TranscriptRow } from './transcript-rows.ts'

const FACE_PX = 24
const MINI_PX = 14
const FRESH_MS = 1400
const CONFETTI_GLYPHS = ['✦', '+', '·', '*', '✓', '˙', '✶']
const CONFETTI_ACCENTS = [160, 250, 32]

type ToolCall = Extract<TranscriptItem, { kind: 'tool_call' }>

export type Speaker = { kind: 'person'; author?: MessageAuthor } | { kind: 'agent'; name: string; row?: SessionRow } | { kind: 'self' }

// Everything the experience layer knows about who speaks in one session's transcript.
export type Cast = {
  self: { name: string; row?: SessionRow }
  you?: MessageAuthor
  agentRow: (name: string, sessionId?: string) => SessionRow | undefined
}

function rowOf(info: SessionInfo): SessionRow {
  return { hostId: '', hostName: '', local: true, adapter: info.engine ?? 'claude', state: sessionState(info), info, unseen: 0 }
}

export function useCast({
  sessionId,
  session,
  peerRows,
  you,
}: {
  sessionId: string | undefined
  session: SessionInfo | undefined
  peerRows?: Readonly<Record<string, SessionRow>>
  you?: MessageAuthor
}): Cast {
  return useMemo(() => {
    const listed = sessionId === undefined ? undefined : peerRows?.[sessionId]
    const row = listed ?? (session ? rowOf(session) : undefined)
    const byName = new Map<string, SessionRow>()
    for (const peer of Object.values(peerRows ?? {})) {
      const name = peer.info.agent?.name
      if (name && !byName.has(name)) {
        byName.set(name, peer)
      }
    }
    return {
      self: { name: row?.info.agent?.name ?? 'Agent', row },
      you,
      agentRow: (name, id) => (id !== undefined ? peerRows?.[id] : undefined) ?? byName.get(name),
    }
  }, [sessionId, session, peerRows, you])
}

function speakerOf(row: TranscriptRow | undefined, cast: Cast): Speaker | undefined {
  if (!row || 'line' in row || 'text' in row) {
    return undefined
  }
  return 'item' in row ? itemSpeaker(row.item, cast) : { kind: 'self' }
}

function itemSpeaker(item: TranscriptItem, cast: Cast): Speaker {
  if (item.kind !== 'user') {
    return { kind: 'self' }
  }
  const origin = item.origin
  if (origin?.kind === 'peer') {
    const name = origin.name ?? 'peer'
    return { kind: 'agent', name, row: cast.agentRow(name, origin.sessionId) }
  }
  return { kind: 'person', author: item.author ?? cast.you }
}

function speakerKey(speaker: Speaker | undefined): string | undefined {
  if (!speaker) {
    return undefined
  }
  if (speaker.kind === 'self') {
    return 'self'
  }
  return speaker.kind === 'agent' ? `agent:${speaker.name}` : `person:${speaker.author?.login ?? speaker.author?.name ?? ''}`
}

function isPeerSendRow(row: TranscriptRow | undefined): boolean {
  return row !== undefined && 'item' in row && row.item.kind === 'tool_call' && isPeerSendTool(row.item.name)
}

function turnSpeaker(rows: readonly TranscriptRow[], index: number, cast: Cast): Speaker | undefined {
  const speaker = speakerOf(rows[index], cast)
  return speaker && speakerKey(speaker) !== speakerKey(speakerOf(rows[index - 1], cast)) ? speaker : undefined
}

// A peer send draws its own "X to Y" line, so the turn heading skips it and the row after it gets the plain one back.
function headingSpeaker(rows: readonly TranscriptRow[], index: number, cast: Cast): Speaker | undefined {
  if (isPeerSendRow(rows[index])) {
    return undefined
  }
  return turnSpeaker(rows, index, cast) ?? (isPeerSendRow(rows[index - 1]) ? speakerOf(rows[index], cast) : undefined)
}

function hueOf(speaker: Speaker, cast: Cast): number {
  if (speaker.kind === 'person') {
    return personHue(speaker.author)
  }
  const row = speaker.kind === 'self' ? cast.self.row : speaker.row
  return row ? agentHue(row.info) : nameHue(speaker.kind === 'self' ? cast.self.name : speaker.name)
}

function labelOf(speaker: Speaker, cast: Cast): string {
  if (speaker.kind === 'self') {
    return cast.self.name
  }
  if (speaker.kind === 'agent') {
    return speaker.name
  }
  return !speaker.author || sameAuthor(speaker.author, cast.you) ? 'You' : speaker.author.name
}

function hueStyle(hue: number): CSSProperties {
  return { '--h': hue } as CSSProperties
}

export function SpeakerFace({ speaker, cast, size = FACE_PX, live }: { speaker: Speaker; cast: Cast; size?: number; live?: boolean }) {
  const label = labelOf(speaker, cast)
  const row = speaker.kind === 'self' ? cast.self.row : speaker.kind === 'agent' ? speaker.row : undefined
  if (row) {
    return <AgentAvatar row={row} size={size} badge={false} state={live ? undefined : 'idle'} title={label} className="xp-face" />
  }
  const initial = (speaker.kind === 'person' ? (speaker.author?.name ?? 'You') : label).trim().charAt(0).toUpperCase() || '?'
  return (
    <span className="xp-face xp-initial" title={label} style={{ ...hueStyle(hueOf(speaker, cast)), width: size, height: size }}>
      <PersonTile initial={initial} author={speaker.kind === 'person' && speaker.author ? authorKey(speaker.author) : undefined} />
    </span>
  )
}

export function SpeakerName({ speaker, cast, mini = false }: { speaker: Speaker; cast: Cast; mini?: boolean }) {
  return (
    <span className="xp-name" style={hueStyle(hueOf(speaker, cast))}>
      {mini ? (
        <span className="xp-mini">
          <SpeakerFace speaker={speaker} cast={cast} size={MINI_PX} />
        </span>
      ) : null}
      {labelOf(speaker, cast)}
    </span>
  )
}

function Heading({ speaker, cast }: { speaker: Speaker; cast: Cast }) {
  return (
    <span className="xp-heading">
      <SpeakerName speaker={speaker} cast={cast} />
      {speaker.kind === 'agent' ? (
        <>
          {' '}
          <span className="xp-dim">to</span> <SpeakerName speaker={{ kind: 'self' }} cast={cast} mini />
        </>
      ) : null}
    </span>
  )
}

function confetti(target: HTMLElement, hues: readonly number[]): void {
  const box = target.getBoundingClientRect()
  const style = getComputedStyle(target)
  const lightness = style.getPropertyValue('--xp-l')
  const chroma = style.getPropertyValue('--xp-c')
  for (let i = 0; i < 18; i++) {
    const bit = document.createElement('span')
    bit.className = 'xp-bit'
    bit.textContent = CONFETTI_GLYPHS[i % CONFETTI_GLYPHS.length]!
    bit.style.color = identityColor(lightness, chroma, hues[i % hues.length]!)
    bit.style.font = style.font
    document.body.append(bit)
    const x0 = box.left + 60 + Math.random() * Math.min(160, box.width / 2)
    const y0 = box.top + 4
    const dx = (Math.random() - 0.5) * Math.min(420, box.width)
    const up = 40 + Math.random() * 100
    const flight = bit.animate(
      [
        { transform: `translate(${x0}px, ${y0}px) scale(0.4)`, opacity: 1 },
        { transform: `translate(${x0 + dx * 0.6}px, ${y0 - up}px) scale(1.2) rotate(${dx}deg)`, opacity: 1, offset: 0.45 },
        { transform: `translate(${x0 + dx}px, ${y0 + 60 + Math.random() * 60}px) scale(0.8) rotate(${dx * 2}deg)`, opacity: 0 },
      ],
      { duration: 900 + Math.random() * 500, easing: 'cubic-bezier(0.2, 0.6, 0.4, 1)' },
    )
    flight.addEventListener('finish', () => bit.remove())
    flight.addEventListener('cancel', () => bit.remove())
  }
}

type FreshApprovals = { at: ReadonlyMap<string, number>; burst: Set<string> }

// When each approval was allowed in front of this client: only a live `permission_resolved`, never one that replays.
export function useFreshApprovals(
  handle: SessionHandle | undefined,
  session: SessionInfo | undefined,
  pending: readonly PermissionRequest[],
): FreshApprovals {
  const fresh = useRef({ at: new Map<string, number>(), burst: new Set<string>() })
  const [, redraw] = useState(0)
  const latest = useRef({ session, pending })
  latest.current = { session, pending }
  useEffect(() => {
    if (!handle) {
      return
    }
    const toolUseOf = (requestId: string) => latest.current.pending.find((request) => request.id === requestId)?.toolUseId
    return watchFreshAllows(handle, latest.current.session, toolUseOf, (toolUseId) => {
      fresh.current.at.set(toolUseId, Date.now())
      redraw((n) => n + 1)
    })
  }, [handle])
  return fresh.current
}

function Granted({ item, cast, fresh }: { item: ToolCall; cast: Cast; fresh: FreshApprovals }) {
  const answered = item.answeredBy!
  const allow = answered.behavior === 'allow'
  const speaker: Speaker = { kind: 'person', author: answered.author }
  const resolvedAt = fresh.at.get(item.id)
  const isFresh = allow && resolvedAt !== undefined && Date.now() - resolvedAt < FRESH_MS
  const hue = hueOf(speaker, cast)
  const line = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!isFresh || fresh.burst.has(item.id) || !line.current) {
      return
    }
    fresh.burst.add(item.id)
    if (!reducedMotion()) {
      confetti(line.current, [hue, ...CONFETTI_ACCENTS])
    }
  }, [isFresh, item.id, hue, fresh])
  const subject = toolInputPreview(item.input, 60)
  return (
    <div ref={line} className="xp-granted" data-deny={allow ? undefined : ''} data-fresh={isFresh || undefined}>
      <span className="xp-seal">{allow ? '✓' : '✕'}</span>
      <span className="xp-granted-verb">{allow ? 'Approved' : 'Denied'}</span> <span className="xp-dim">by</span>{' '}
      <SpeakerName speaker={speaker} cast={cast} mini />
      <span className="xp-faint">
        {' '}
        · {item.name}
        {subject ? `(${subject})` : ''}
      </span>
    </div>
  )
}

function footerOf(row: TranscriptRow | undefined, cast: Cast, fresh: FreshApprovals): ReactNode {
  const answered = row ? answeredCalls(row) : []
  return answered.length ? answered.map((call) => <Granted key={call.id} item={call} cast={cast} fresh={fresh} />) : null
}

export function useExperienceLane(cast: Cast, fresh: FreshApprovals, rowExtra?: (row: TranscriptRow) => ReactNode): TranscriptLane {
  const freshCount = fresh.at.size
  return useMemo(
    () => ({
      render: (rows, index) => {
        const speaker = turnSpeaker(rows, index, cast)
        return speaker ? <SpeakerFace speaker={speaker} cast={cast} /> : null
      },
      heading: (rows, index) => {
        const speaker = headingSpeaker(rows, index, cast)
        return speaker ? <Heading speaker={speaker} cast={cast} /> : null
      },
      footer: (rows, index) => {
        const granted = footerOf(rows[index], cast, fresh)
        const extra = rows[index] ? rowExtra?.(rows[index]) : null
        return granted || extra ? (
          <>
            {granted}
            {extra}
          </>
        ) : null
      },
      band: (rows, index) => {
        const speaker = speakerOf(rows[index], cast)
        return speaker?.kind === 'person' ? hueOf(speaker, cast) : undefined
      },
      markHue: (kind, item) => {
        if (kind === 'turn') {
          return hueOf({ kind: 'self' }, cast)
        }
        return kind === 'user' ? hueOf(itemSpeaker(item, cast), cast) : undefined
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new fresh approval must redraw its footer
    [cast, fresh, freshCount, rowExtra],
  )
}

export function useAgentNameRenderer(cast: Cast): (name: string) => ReactNode {
  return useMemo(
    () => (name: string) => {
      const self = name === cast.self.name
      const speaker: Speaker = self ? { kind: 'self' } : { kind: 'agent', name, row: cast.agentRow(name) }
      return <SpeakerName speaker={speaker} cast={cast} mini={!self} />
    },
    [cast],
  )
}

// The gateway's own fold, run over this client's events so the bar leads the polled list. Replay coalesces status
// changes, so it is never folded alone: the attach frame's `activity` seeds it and only events after its `lastSeq` count.
// `undefined` until an attach frame seeded it, then `null` whenever the fold holds none.
export function useLiveActivity(handle: SessionHandle | undefined, session: SessionInfo | undefined): SessionActivity | null | undefined {
  const [activity, setActivity] = useState<SessionActivity | null | undefined>(undefined)
  const latest = useRef({ session })
  latest.current = { session }
  useEffect(() => {
    if (!handle) {
      return
    }
    const stop = watchActivity(handle, latest.current.session, setActivity)
    return () => {
      stop()
      setActivity(undefined)
    }
  }, [handle])
  return activity
}

export function useLiveStatus(state: TranscriptState, info: SessionInfo | undefined, handle: SessionHandle | undefined): AgentStatus {
  const activity = useLiveActivity(handle, state.session)
  const pending = state.pendingApprovals.length
  return useMemo(
    () => (info ? agentStatus(info, { status: state.status, pendingPermissionCount: pending, activity }) : { state: 'idle', text: '' }),
    [info, state.status, pending, activity],
  )
}

function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

// One row above the composer: who is working, on what, for how long. The right side is presence's.
export function LiveBar({ status, cast, right }: { status: AgentStatus; cast: Cast; right?: ReactNode }) {
  const now = useTicker(status.state !== 'idle' && status.since !== undefined)
  if (status.state === 'idle' && !right) {
    return null
  }
  const self: Speaker = { kind: 'self' }
  return (
    <div className="xp-livebar" data-slot="live-bar">
      {status.state === 'idle' ? (
        <span className="xp-live" />
      ) : (
        <span className="xp-live" data-state={status.state} role="status">
          <span className="xp-live-face">
            <SpeakerFace speaker={self} cast={cast} size={MINI_PX} live />
          </span>
          <SpeakerName speaker={self} cast={cast} />
          <span className="xp-live-text">
            <span className="xp-live-sep">· </span>
            <span className={status.state === 'working' ? 'term-shimmer' : undefined}>
              {status.text}
              {status.state === 'working' ? '…' : ''}
            </span>
          </span>
          {status.since === undefined ? null : <span className="xp-live-time">({elapsed(now - status.since)})</span>}
        </span>
      )}
      {right ? <span className="xp-live-right">{right}</span> : null}
    </div>
  )
}
