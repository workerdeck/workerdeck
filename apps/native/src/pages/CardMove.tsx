import { computed, effect, signal, Text, untracked, View, type ListRef, type ScrollEvent, type ViewRef } from 'nsh'
import { AlertDialog } from 'nsh/base'
import { Haptics } from 'nsh/mobile'
import { platform } from 'os'
import { Sessions as Core, type CardDragTarget, type CardFrame, type SessionCard } from 'wd-core'
import { sessions } from '../store'
import { Face } from '../ui'
import { readFrames, type Cell } from './CardFrames'

// Moving an agent: a card grabbed by its grip lifts and the core says what the place under the finger means
// (`Sessions.cardDragMove`): a place among its own team's members, onto an agent to join it, or out of its team.
// Team order is the gateway's, so nothing moves until the drop. The core hit-tests the frames of the cards drawn
// now (`readFrames`), and `shifts` counts everything that can move them: a scroll, a cell mounted, gone or given
// another card. Frames read before the last shift aim at nothing, the edge scroll waits for the reading, and the
// drop reads once more and resolves the finger against that, or asks for nothing.
const LIFTED = 52
const EDGE = 72
const STEP = 12
const SLOP = 4
const READS = 3

type Carried = { card: SessionCard; y: number; target: CardDragTarget | null }

export const carried = signal<Carried | null>(null)

const cells = new Set<Cell>()
const frame = { top: 0, height: 0 }
const scroll = { y: 0, max: Infinity }
let frames: CardFrame[] = []
let list: (() => ListRef | undefined) | null = null
let timer: ReturnType<typeof setInterval> | null = null
let finger: number | null = null
let grab = 0
let from = 0
let moved = false
let ticks = 0
let surveying = false
let lifted = false
let settling = false
let shifts = 0
let read = -1
let aims = 0

const phone = platform() === 'ios' || platform() === 'android'

function shifted() {
  shifts += 1
  if (lifted) {
    void survey()
  }
}

// A mounted card's cell, so a drag can ask where it is.
export function cell(mounted: Cell) {
  effect(() => {
    cells.add(mounted)
    return () => {
      cells.delete(mounted)
      shifted()
    }
  })
  effect(() => {
    mounted.key()
    untracked(shifted)
  })
}

export function cardScrolled(e: ScrollEvent) {
  scroll.y = e.offset.y
  scroll.max = Math.max(0, e.contentSize.height - e.size.height)
  shifted()
}

function same(a: CardDragTarget | null, b: CardDragTarget | null) {
  return a?.lane === b?.lane && a?.before === b?.before && a?.join === b?.join && a?.leave === b?.leave && a?.refusal === b?.refusal
}

function reading() {
  return readFrames(cells, () => shifts, () => scroll.y - frame.top)
}

// The answer comes a turn later, so only the latest question's is drawn. No frames is a question too: its answer
// is no target.
async function aim() {
  const held = carried()
  if (!held || !moved || read !== shifts) {
    return
  }
  const mine = ++aims
  const drag = grab
  const target = await Core.cardDragMove(frames, held.y - frame.top + scroll.y)
  const now = carried()
  if (mine !== aims || drag !== grab || !now || same(target, now.target)) {
    return
  }
  carried.set({ ...now, target })
  if (phone && target) {
    Haptics.selection()
  }
}

async function survey() {
  if (surveying) {
    return
  }
  surveying = true
  try {
    while (lifted && read !== shifts) {
      const at = shifts
      const got = await reading()
      if (got && lifted) {
        frames = got
        read = at
      } else if (at === shifts) {
        break
      }
    }
  } finally {
    surveying = false
  }
  void aim()
}

function tick() {
  const held = carried()
  if (!held) {
    return
  }
  ticks += 1
  if (ticks % 20 === 0) {
    read = -1
  }
  if (read !== shifts) {
    void survey()
  }
  if (!moved || surveying || read !== shifts) {
    return
  }
  const step = held.y < frame.top + EDGE ? -STEP : held.y > frame.top + frame.height - EDGE ? STEP : 0
  const next = Math.min(scroll.max, Math.max(0, scroll.y + step))
  if (step !== 0 && next !== scroll.y) {
    list?.()?.scrollToOffset({ offset: next, animated: false })
  }
}

function where(key: string) {
  return [...cells].find((c) => c.key() === key)?.ref()?.measure()
}

export async function grabCard(card: SessionCard, y: number, around: ViewRef | undefined, ref: () => ListRef | undefined) {
  if (carried() || settling) {
    return
  }
  const mine = ++grab
  finger = y
  const [box, before] = await Promise.all([around?.measure(), where(card.key)])
  if (mine !== grab) {
    return
  }
  if (!box || finger === null) {
    finger = null
    return
  }
  frame.top = box.pagePosition.y
  frame.height = box.bounds.size.height
  list = ref
  from = y
  moved = Math.abs(finger - y) >= SLOP
  frames = []
  read = -1
  ticks = 0
  if (phone) {
    Haptics.impact('medium')
  }
  Core.beginCardDrag(card.key)
  lifted = true
  carried.set({ card, y: finger, target: null })
  if (timer) {
    clearInterval(timer)
  }
  timer = setInterval(tick, 16)
  // The teams fold and the grabbed one unfolds, which moves the card: the list scrolls it back under the finger.
  await around?.measure()
  const after = mine === grab ? await where(card.key) : null
  if (mine !== grab) {
    return
  }
  const shift = before && after ? after.pagePosition.y - before.pagePosition.y : 0
  if (shift !== 0) {
    ref()?.scrollToOffset({ offset: Math.min(scroll.max, Math.max(0, scroll.y + shift)), animated: false })
  }
  void survey()
}

export function trackCard(y: number) {
  if (finger !== null) {
    finger = y
  }
  const held = carried()
  if (held && held.y !== y) {
    moved ||= Math.abs(y - from) >= SLOP
    carried.set({ ...held, y })
    void aim()
  }
}

const TITLES: Record<string, string> = { yes: 'The team order was not saved', no: "That didn't work", unknown: 'The move may have gone through' }

function tell(title: string, description: string) {
  AlertDialog.show({ title, description, actions: [{ id: 'ok', label: 'OK', role: 'cancel' }] })
}

// The card is down; the list is read as it is now and the finger's last place resolved against that. A list that
// gives no whole reading gets no move. A refusal the lifted card already showed is not said twice.
async function settle(held: Carried, commit: boolean) {
  const { hostId, sessionId, agentId, conversation } = held.card
  try {
    let now: CardFrame[] | null = null
    for (let tries = 0; commit && !now && tries < READS; tries += 1) {
      now = await reading()
    }
    const target = { hostId, sessionId, agentId: agentId ?? null, conversation }
    const outcome = await Core.endCardDrag(target, now ?? [], held.y - frame.top + scroll.y, now !== null)
    if (outcome.message && outcome.message !== held.target?.refusal) {
      tell(TITLES[outcome.committed] ?? TITLES.no!, outcome.message)
    }
  } catch (error) {
    tell(TITLES.no!, String(error))
  } finally {
    settling = false
  }
}

// Puts the card down; with `commit` the gateway is asked for what its place means.
export function release(commit: boolean) {
  grab += 1
  finger = null
  lifted = false
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  const held = carried()
  if (!held) {
    return
  }
  carried.set(null)
  settling = true
  void settle(held, commit && moved)
}

function drawn(): SessionCard[] {
  return sessions().groups.flatMap((g) => (g.collapsed ? g.folded : g.cards))
}

// The drop line of a place among a team's members: above the card it lands before, or below the team's last member.
// The card's own place draws none.
export const line = computed((): { key: string; below: boolean } | null => {
  const held = carried()
  const target = held?.target
  if (!held || !target || target.join || target.leave || target.refusal || !target.lane.startsWith('team:')) {
    return null
  }
  const cards = drawn()
  const lead = cards.findIndex((c) => c.key === target.lane.slice(5))
  const team: string[] = []
  for (let i = lead + 1; lead >= 0 && (cards[i]?.depth ?? 0) > 0; i += 1) {
    team.push(cards[i]!.key)
  }
  const own = team.indexOf(held.card.key)
  if (own >= 0 && (team[own + 1] ?? null) === (target.before ?? null)) {
    return null
  }
  if (target.before) {
    return { key: target.before, below: false }
  }
  const last = team.filter((key) => key !== held.card.key).at(-1)
  return last ? { key: last, below: true } : null
})

function caption(held: Carried): { text: string; tone: string } | null {
  const target = held.target
  if (target?.refusal) {
    return { text: target.refusal, tone: 'text-warning' }
  }
  if (target?.join) {
    const lead = drawn().find((c) => c.key === target.join)
    return { text: `Join ${lead?.title ?? 'this agent'}`, tone: 'text-primary' }
  }
  if (target?.leave) {
    return { text: 'Leave the team', tone: 'text-primary' }
  }
  return held.card.depth === 0 ? { text: 'Drop on an agent to join it', tone: 'text-fg-3' } : null
}

// The lifted card, following the finger over the list.
export function LiftedCard() {
  return (
    <If when={carried()}>
      {(held) => (
        <View
          class="absolute inset-x-2 flex-row items-center gap-3 rounded-2xl bg-elevated px-3 shadow-lg"
          style={{ pointerEvents: 'none', height: LIFTED, top: held().y - frame.top - LIFTED / 2 }}
          testID="card-lifted"
        >
          <If when={held().card.face}>{(face) => <Face face={face()} size={28} />}</If>
          <View class="min-w-0 flex-1">
            <Text class="line-clamp-1 text-[15px] font-semibold text-fg-name">{held().card.title}</Text>
            <If when={caption(held())}>
              {(says) => (
                <Text class={`line-clamp-1 text-xs ${says().tone}`} testID="card-lifted-caption">
                  {says().text}
                </Text>
              )}
            </If>
          </View>
        </View>
      )}
    </If>
  )
}
