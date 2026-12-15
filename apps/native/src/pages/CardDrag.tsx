import { effect, signal, untracked, View, type JSX, type ListRef, type ScrollEvent, type ViewRef } from 'nsh'
import { AlertDialog } from 'nsh/base'
import { Haptics } from 'nsh/mobile'
import { platform } from 'os'
import { Sessions as Core, type CardDragTarget, type CardFrame, type SessionCard } from 'wd-core'
import { readFrames, type Cell } from './CardFrames'
import { animate } from './ProjectDrag'

// Moving an agent: a card grabbed by its grip lifts and follows the finger on y alone, and the core says which stop
// its top edge is at (`Sessions.cardDragMove`): a place among a team's members, its own or another, or out of every
// team. The list shows that stop as a gap the other cards make room for (`withGap`), drawn at the stop's depth. The
// core reads the cards as they rest with the gap closed, so frames read before the gap last moved still answer the
// same; frames read before a scroll or a cell change aim at nothing (`shifts`). The drop reads once more. From
// `beginCardDrag` until `endCardDrag` answers, the core keeps the list as it was drawn at the lift, so no poll moves a
// card under the finger; `endCardDrag` is therefore always called, a failed reading included, and a call that
// fails is followed by `cancelCardDrag`.
const SLIDE_MS = 180
const EDGE = 72
const STEP = 12
const SLOP = 4
const READS = 3

type Carried = { card: SessionCard; y: number; target: CardDragTarget | null }

export const carried = signal<Carried | null>(null)
// A dropped card keeps the place its gap showed until the gateway has answered and the list is the core's again.
const landing = signal<Carried | null>(null)

const cells = new Set<Cell>()
const frame = { top: 0, height: 0 }
const scroll = { y: 0, max: Infinity }
let frames: CardFrame[] = []
let list: (() => ListRef | undefined) | null = null
let timer: ReturnType<typeof setInterval> | null = null
let finger: number | null = null
let grab = 0
let from = 0
let hold = 0
let moved = false
let surveying = false
let settling = false
let shifts = 0
let read = -1
let aims = 0
let still = 0

const phone = platform() === 'ios' || platform() === 'android'

function shifted() {
  shifts += 1
}

export function cardCell(mounted: Cell) {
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

export function cardsScrolled(e: ScrollEvent) {
  scroll.y = e.offset.y
  scroll.max = Math.max(0, e.contentSize.height - e.size.height)
  shifted()
}

function gap(target: CardDragTarget | null | undefined) {
  return target?.gap ? `${target.gapGroup}:${target.gapBefore ?? ''}:${target.gapMember}` : ''
}

function same(a: CardDragTarget | null, b: CardDragTarget | null) {
  return a?.lane === b?.lane && a?.before === b?.before && a?.join === b?.join && a?.leave === b?.leave && a?.refusal === b?.refusal && gap(a) === gap(b)
}

function reading() {
  return readFrames(cells, () => shifts, () => scroll.y - frame.top)
}

function top(y: number) {
  return y - hold - frame.top + scroll.y
}

// A project's cards as the list draws them under a drag: the lifted card out of the place it rests in and in the
// gap its stop shows, as a member or not. With no gap to show it stays where it rests.
export function withGap(group: string, cards: SessionCard[]): SessionCard[] {
  const held = carried() ?? landing()
  const target = held?.target
  if (!held || !target?.gap) {
    return cards
  }
  const others = cards.filter((card) => card.key !== held.card.key)
  if (target.gapGroup !== group) {
    return others
  }
  const at = target.gapBefore ? others.findIndex((card) => card.key === target.gapBefore) : -1
  const shown = { ...held.card, depth: target.gapMember ? 1 : 0 }
  return at < 0 ? [...others, shown] : [...others.slice(0, at), shown, ...others.slice(at)]
}

// The answer comes a turn later, so only the latest question's is drawn.
async function aim() {
  const held = carried()
  if (!held || !moved || read !== shifts) {
    return
  }
  const mine = ++aims
  const drag = grab
  const target = await Core.cardDragMove(frames, top(held.y))
  const now = carried()
  if (mine !== aims || drag !== grab || !now || same(target, now.target)) {
    return
  }
  if (gap(target) !== gap(now.target)) {
    still = Date.now() + SLIDE_MS
    animate(SLIDE_MS)
  }
  carried.set({ ...now, target })
  if (phone) {
    Haptics.selection()
  }
}

async function survey() {
  if (surveying) {
    return
  }
  surveying = true
  const mine = grab
  try {
    const at = shifts
    const got = await reading()
    if (got && carried() && mine === grab) {
      frames = got
      read = at
    }
  } finally {
    surveying = false
  }
  void aim()
}

function tick() {
  const held = carried()
  if (!held || Date.now() < still) {
    return
  }
  if (read !== shifts) {
    void survey()
    return
  }
  if (!moved || surveying) {
    return
  }
  const step = held.y < frame.top + EDGE ? -STEP : held.y > frame.top + frame.height - EDGE ? STEP : 0
  const next = Math.min(scroll.max, Math.max(0, scroll.y + step))
  if (step !== 0 && next !== scroll.y) {
    list?.()?.scrollToOffset({ offset: next, animated: false })
  }
}

export async function grabCard(card: SessionCard, y: number, around: ViewRef | undefined, ref: () => ListRef | undefined) {
  if (carried() || settling) {
    return
  }
  const mine = ++grab
  finger = y
  const own = [...cells].find((cell) => cell.key() === card.key)
  const [box, row] = await Promise.all([around?.measure(), own?.ref()?.measure()])
  if (mine !== grab) {
    return
  }
  if (!box || !row || finger === null) {
    finger = null
    return
  }
  frame.top = box.pagePosition.y
  frame.height = box.bounds.size.height
  list = ref
  from = y
  hold = y - row.pagePosition.y
  moved = Math.abs(finger - y) >= SLOP
  frames = []
  read = -1
  still = 0
  if (phone) {
    Haptics.impact('medium')
  }
  Core.beginCardDrag(card.key)
  carried.set({ card, y: finger, target: null })
  if (timer) {
    clearInterval(timer)
  }
  timer = setInterval(tick, 16)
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

// The card is down; the list is read as it is now and its last place resolved against that. A list that gives no
// whole reading gets no move. A refusal the lifted card already showed is not said twice.
async function settle(held: Carried, commit: boolean) {
  const { hostId, sessionId, agentId, conversation } = held.card
  try {
    let now: CardFrame[] | null = null
    for (let tries = 0; commit && !now && tries < READS; tries += 1) {
      now = await reading().catch(() => null)
    }
    const target = { hostId, sessionId, agentId: agentId ?? null, conversation }
    const outcome = await Core.endCardDrag(target, now ?? [], top(held.y), now !== null)
    if (outcome.message && outcome.message !== held.target?.refusal) {
      tell(TITLES[outcome.committed] ?? TITLES.no!, outcome.message)
    }
  } catch (error) {
    Core.cancelCardDrag()
    tell(TITLES.no!, String(error))
  } finally {
    settling = false
    animate(SLIDE_MS)
    landing.set(null)
  }
}

// Puts the card down; with `commit` its stop is read again where it was let go, whatever the last answer drawn
// was (a refusal it has since left included), and the gateway is asked for what that means.
export function release(commit: boolean) {
  grab += 1
  finger = null
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  const held = carried()
  if (!held) {
    return
  }
  const asks = commit && moved
  const stays = asks && !!held.target?.gap
  if (!stays) {
    animate(SLIDE_MS)
  }
  landing.set(stays ? held : null)
  carried.set(null)
  settling = true
  void settle(held, asks)
}

// The lifted card itself, drawn by the list's own component over the list at the finger, as the member or the
// agent of no team its stop makes it; `refusal` is why the stop cannot take it.
export function LiftedCard(props: { children: (card: SessionCard, refusal: string | null) => JSX.Element }) {
  const shown = () => {
    const held = carried()
    return held ? { ...held.card, depth: held.target?.gap ? (held.target.gapMember ? 1 : 0) : held.card.depth } : null
  }
  return (
    <If when={shown()}>
      {(card) => (
        <View
          class="absolute inset-x-0"
          style={{ pointerEvents: 'none', top: (carried()?.y ?? 0) - hold - frame.top }}
          testID={carried()?.target?.gap ? (carried()?.target?.gapMember ? 'card-lifted-member' : 'card-lifted-out') : 'card-lifted'}
        >
          {props.children(card(), carried()?.target?.refusal ?? null)}
        </View>
      )}
    </If>
  )
}
