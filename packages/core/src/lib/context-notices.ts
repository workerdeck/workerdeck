import { randomUUID } from 'node:crypto'
import {
  compactionPoint,
  contextLevel,
  contextPercent,
  isContextLevel,
  type ContextLevel,
  type ContextReading,
  type SessionEventBody,
} from '@workerdeck/protocol'

// Who hears about the handoff: a member's lead, the agent itself when it holds `context_reset`, or the person.
export type ContextNoticeAudience = { kind: 'member'; lead: string } | { kind: 'self' } | { kind: 'person' }

// Asked at every delivery, so the agent's switch, a rename and a team change apply at once. Undefined sends nothing.
export type ContextNoticeSource = () => ContextNoticeAudience | undefined

export type ContextNotice = { uuid: string; level: ContextLevel; text: string; envelope: string }

export type ContextNoticeEvent = Extract<SessionEventBody, { type: 'context_notice' }>

const RANK: Record<ContextLevel, number> = { caution: 1, critical: 2 }

// Names its sender: inside a person's message the model would otherwise read it as the person's own words.
const ENVELOPE_OPEN = '<context-notice from="workerdeck" level="'
const ENVELOPE = /\n{0,2}<context-notice from="workerdeck" level="([a-z]+)">\n([^<]*)\n<\/context-notice>\s*$/

export class ContextNotices {
  readonly #source: ContextNoticeSource | undefined
  readonly #reading: () => ContextReading | undefined
  readonly #emit: (event: ContextNoticeEvent) => void
  #sent: ContextLevel | undefined
  #claim: ContextNotice | undefined
  #cleared = new WeakSet<ContextNotice>()
  #compacting = false
  // The reading a compaction left behind in the log; anything that still repeats it describes the old context.
  #stale: number | undefined
  #generation = 0

  constructor(
    source: ContextNoticeSource | undefined,
    reading: () => ContextReading | undefined,
    emit: (event: ContextNoticeEvent) => void,
  ) {
    this.#source = source
    this.#reading = reading
    this.#emit = emit
  }

  get sent(): ContextLevel | undefined {
    return this.#sent
  }

  // Moves with every reset and compaction: a reading asked for under an older one is about a context that is gone.
  get generation(): number {
    return this.#generation
  }

  carry(level: ContextLevel): void {
    this.#sent ??= level
  }

  // Synchronous, and one at a time: parallel tool calls ask together.
  claim(): ContextNotice | undefined {
    if (this.#claim || this.#compacting) {
      return undefined
    }
    const usage = this.#reading()
    const level = contextLevel(usage)
    if (!usage || !level || usage.totalTokens === this.#stale || (this.#sent && RANK[level] <= RANK[this.#sent])) {
      return undefined
    }
    const audience = this.#source?.()
    if (!audience) {
      return undefined
    }
    const text = contextNoticeText(level, usage, audience)
    this.#claim = { uuid: randomUUID(), level, text, envelope: contextNoticeEnvelope(level, text) }
    return this.#claim
  }

  confirm(notice: ContextNotice): void {
    if (this.#cleared.has(notice)) {
      return
    }
    if (this.#claim === notice) {
      this.#claim = undefined
      this.#sent = notice.level
    }
    this.#emit({ type: 'context_notice', uuid: notice.uuid, level: notice.level, text: notice.text })
  }

  release(notice: ContextNotice): void {
    if (this.#claim === notice) {
      this.#claim = undefined
    }
  }

  observe(body: SessionEventBody): void {
    switch (body.type) {
      case 'status_changed': {
        if (body.status === 'idle') {
          this.#compacting = false
        }
        return
      }
      case 'conversation_reset': {
        if (this.#claim) {
          this.#cleared.add(this.#claim)
        }
        this.#startOver()
        return
      }
      case 'context_compacted': {
        if (body.parentToolUseId != null) {
          return
        }
        this.#compacting = body.pending === true
        if (isLandedCompaction(body)) {
          this.#startOver()
          this.#stale = this.#reading()?.totalTokens
        }
        return
      }
      default: {
        return
      }
    }
  }

  #startOver(): void {
    this.#claim = undefined
    this.#sent = undefined
    this.#compacting = false
    this.#stale = undefined
    this.#generation += 1
  }
}

export function isLandedCompaction(body: SessionEventBody): boolean {
  return body.type === 'context_compacted' && body.parentToolUseId == null && !body.pending && body.error === undefined
}

export function contextNoticeText(level: ContextLevel, usage: ContextReading, audience: ContextNoticeAudience): string {
  const at = compactionPoint(usage)
  if (at !== undefined) {
    return (
      `Your context is at ${tokens(usage.totalTokens)} tokens, and the engine compacts this conversation by itself at ${tokens(at)}. ` +
      'No need to stop or hurry. Save your handoff notes now, so nothing important is lost.'
    )
  }
  const head = `Your context is at ${contextPercent(usage.percentage)}% (${tokens(usage.totalTokens)} of ${tokens(usage.maxTokens)} tokens).`
  return level === 'critical'
    ? `${head} Finish the current step, write your handoff notes, then ${criticalStep(audience)}.`
    : `${head} No need to stop, hurry or reset. Keep working, and ${cautionStep(audience)} so a handoff can be planned.`
}

// Never names `context_reset`: an agent told about it at this level resets after its current task, unasked.
function cautionStep(audience: ContextNoticeAudience): string {
  return audience.kind === 'member'
    ? `mention it in your next report to your lead, ${plain(audience.lead)},`
    : 'mention it to the person you work with when your current task is done,'
}

function criticalStep(audience: ContextNoticeAudience): string {
  switch (audience.kind) {
    case 'member': {
      return `tell your lead, ${plain(audience.lead)}, that you need a fresh conversation`
    }
    case 'self': {
      return 'start fresh with context_reset'
    }
    case 'person': {
      return 'ask the person you work with for a fresh conversation'
    }
  }
}

// The envelope's own syntax may not appear in its body, or a replay could not take it off again.
function plain(name: string): string {
  return name.replace(/[<>\s]+/g, ' ').trim()
}

function tokens(count: number): string {
  return count >= 1_000_000 ? `${Number((count / 1_000_000).toFixed(2))}M` : `${Math.round(count / 1000)}k`
}

export function contextNoticeEnvelope(level: ContextLevel, text: string): string {
  return `${ENVELOPE_OPEN}${level}">\n${text}\n</context-notice>`
}

// The inverse for history an engine reads back. The notice is always the last thing in a message.
export function withoutContextNotice(text: string): { text: string; notice?: ContextNoticeEvent } {
  const match = ENVELOPE.exec(text)
  if (!match || !isContextLevel(match[1])) {
    return { text }
  }
  return { text: text.slice(0, match.index), notice: { type: 'context_notice', uuid: randomUUID(), level: match[1], text: match[2]! } }
}

// A listing preview is cut to a length, so the closing tag is often missing.
export function contextNoticePreview(text: string): string {
  const bare = withoutContextNotice(text).text
  const at = bare.lastIndexOf(ENVELOPE_OPEN)
  return at === -1 || bare.includes('</context-notice>', at) ? bare : bare.slice(0, at).replace(/\n{1,2}$/, '')
}
