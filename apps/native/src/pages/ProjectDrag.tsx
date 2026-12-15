import { effect, LayoutAnimation, reduceMotion, signal, untracked, View, type JSX, type ListRef, type ScrollEvent, type ViewRef } from 'nsh'
import { Haptics } from 'nsh/mobile'
import { platform } from 'os'
import { Sessions as Core, type SessionGroup } from 'wd-core'
import { sessions } from '../store'
import type { Cell } from './CardFrames'
import { readEdges, type Edge } from './ProjectGaps'
import { dropOnto, slotAt, slotTop } from './ProjectSlots'

// Moving a project: a heading grabbed by its grip lifts and every project folds to its heading (`folded`, the list's
// own drawing, no saved fold changes). The lifted heading follows the finger on y alone, and the others make room
// where it would land (`arranged`); the drop saves that order once (`Sessions.moveGroup`) and the projects unfold.
export const HEADING = 56
export const FOLD_MS = 250
const SLIDE_MS = 180
const EDGE = 72
const STEP = 12
const SLOP = 4

type Moving = { key: string; y: number; slot: number }

export const moving = signal<Moving | null>(null)
// The order a drop asked for stands in until the core's own list carries it.
const landed = signal<Moving | null>(null)

const cells = new Set<Cell>()
const frame = { top: 0, height: 0 }
const scroll = { y: 0, max: Infinity }
let edges: Edge[] = []
let list: (() => ListRef | undefined) | null = null
let timer: ReturnType<typeof setInterval> | null = null
let finger: number | null = null
let grab = 0
let from = 0
let hold = 0
let moved = false
let surveying = false
let shifts = 0
let read = -1
let still = 0
let centred = false

const phone = platform() === 'ios' || platform() === 'android'

export function animate(ms: number) {
  if (!reduceMotion()) {
    LayoutAnimation.configureNext(LayoutAnimation.create(ms, 'easeInEaseOut', 'opacity'))
  }
}

function shifted() {
  shifts += 1
}

export function heading(mounted: Cell) {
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

export function projectsScrolled(e: ScrollEvent) {
  scroll.y = e.offset.y
  scroll.max = Math.max(0, e.contentSize.height - e.size.height)
  shifted()
}

function movable(): string[] {
  return sessions()
    .groups.filter((g) => g.reorderable)
    .map((g) => g.key)
}

// While a project is lifted the list draws headings only, the lifted one where it would land.
export function folded(): boolean {
  return moving() !== null
}

export function arranged(groups: SessionGroup[]): SessionGroup[] {
  const held = moving() ?? landed()
  const lifted = groups.find((g) => g.key === held?.key)
  if (!held || !lifted) {
    return groups
  }
  const others = groups.filter((g) => g.reorderable && g !== lifted)
  return [...others.slice(0, held.slot), lifted, ...others.slice(held.slot), ...groups.filter((g) => !g.reorderable)]
}

function top(y: number) {
  return y - hold - frame.top + scroll.y
}

function place() {
  const held = moving()
  if (!held || !moved || read !== shifts || Date.now() < still) {
    return
  }
  const slot = slotAt(edges, movable(), held.key, top(held.y), HEADING)
  if (slot !== undefined && slot !== held.slot) {
    still = Date.now() + SLIDE_MS
    animate(SLIDE_MS)
    moving.set({ ...held, slot })
    if (phone) {
      Haptics.selection()
    }
  }
}

// The fold leaves the lifted heading's gap wherever the list ends up: the list is scrolled once so the gap sits
// under the finger, as far as it can scroll.
function centre(held: Moving) {
  centred = true
  const at = slotTop(edges, movable(), held.key, held.slot, HEADING)
  if (at === undefined) {
    return
  }
  const offset = Math.min(scroll.max, Math.max(0, at - (held.y - hold - frame.top)))
  if (Math.abs(offset - scroll.y) >= 1) {
    list?.()?.scrollToOffset({ offset, animated: false })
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
    const got = await readEdges(cells, () => shifts, () => scroll.y - frame.top)
    if (got && moving() && mine === grab) {
      edges = got
      read = at
    }
  } finally {
    surveying = false
  }
  const held = moving()
  if (held && mine === grab && read === shifts) {
    if (!centred) {
      centre(held)
    }
    place()
  }
}

function tick() {
  const held = moving()
  if (!held || Date.now() < still) {
    return
  }
  if (read !== shifts) {
    void survey()
    return
  }
  place()
  if (!moved || surveying) {
    return
  }
  const step = held.y < frame.top + EDGE ? -STEP : held.y > frame.top + frame.height - EDGE ? STEP : 0
  const next = Math.min(scroll.max, Math.max(0, scroll.y + step))
  if (step !== 0 && next !== scroll.y) {
    list?.()?.scrollToOffset({ offset: next, animated: false })
  }
}

export async function liftProject(group: SessionGroup, y: number, around: ViewRef | undefined, ref: () => ListRef | undefined) {
  if (!group.reorderable || moving()) {
    return
  }
  const mine = ++grab
  finger = y
  const own = [...cells].find((cell) => cell.key() === group.key)
  const [box, row] = await Promise.all([around?.measure(), own?.ref()?.measure()])
  if (mine !== grab) {
    return
  }
  const slot = movable().indexOf(group.key)
  if (!box || finger === null || slot < 0) {
    finger = null
    return
  }
  frame.top = box.pagePosition.y
  frame.height = box.bounds.size.height
  list = ref
  from = y
  hold = row ? y - row.pagePosition.y : HEADING / 2
  moved = Math.abs(finger - y) >= SLOP
  edges = []
  read = -1
  centred = false
  still = Date.now() + FOLD_MS
  if (phone) {
    Haptics.impact('medium')
  }
  animate(FOLD_MS)
  landed.set(null)
  moving.set({ key: group.key, y: finger, slot })
  if (timer) {
    clearInterval(timer)
  }
  timer = setInterval(tick, 16)
}

export function trackProject(y: number) {
  if (finger !== null) {
    finger = y
  }
  const held = moving()
  if (held && held.y !== y) {
    moved ||= Math.abs(y - from) >= SLOP
    moving.set({ ...held, y })
    place()
  }
}

// Puts the heading down where its gap shows and unfolds the projects; without `commit` it goes back. The answer is
// the project that moved, for the list to bring back into view.
export function dropProject(commit: boolean): string | null {
  grab += 1
  finger = null
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  const held = moving()
  if (!held) {
    return null
  }
  const onto = commit && moved ? dropOnto(movable(), held.key, held.slot) : null
  animate(FOLD_MS)
  if (onto) {
    Core.moveGroup(held.key, onto)
    landed.set(held)
    setTimeout(() => landed() === held && landed.set(null), 1000)
  }
  moving.set(null)
  return onto ? held.key : null
}

// The lifted heading itself, drawn by the list's own component over the list, at the finger.
export function LiftedProject(props: { children: (group: SessionGroup) => JSX.Element }) {
  const group = () => sessions().groups.find((g) => g.key === moving()?.key)
  return (
    <If when={group()}>
      {(g) => (
        <View
          class="absolute inset-x-0 rounded-2xl bg-elevated shadow-lg"
          style={{ pointerEvents: 'none', height: HEADING, top: (moving()?.y ?? 0) - hold - frame.top }}
          testID="project-lifted"
        >
          {props.children(g())}
        </View>
      )}
    </If>
  )
}
