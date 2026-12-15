import { effect, LayoutAnimation, reduceMotion, signal, untracked, View, type JSX, type ListRef, type ScrollEvent, type ViewRef } from 'nsh'
import { Haptics } from 'nsh/mobile'
import { platform } from 'os'
import { Sessions as Core, type SessionGroup } from 'wd-core'
import { sessions } from '../store'
import type { Cell } from './CardFrames'
import { dropOnto, readEdges, slotAt, type Edge } from './ProjectSlots'

// Moving a project: a heading grabbed by its grip lifts and every project folds to its heading (`folded`, the list's
// own drawing, no saved fold changes). The folded list is padded and scrolled in the same turn so the lifted
// heading's gap stays under the finger (`padding`). The lifted heading follows the finger on y alone, and the others
// make room where it would land (`arranged`); the drop reads the place under the finger once more, slides or not,
// saves that order once (`Sessions.endGroupDrag`) and the projects unfold. The core keeps the list as it was drawn
// at the lift until then, so no poll moves a heading under the finger.
export const HEADING = 56
export const FOLD_MS = 250
const SLIDE_MS = 180
const EDGE = 72
const STEP = 12
const SLOP = 4

type Moving = { key: string; y: number; slot: number; above: number; below: number }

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
let header: Cell['ref'] | null = null
let headerHeight: number | null = null
let creep = { from: 0, to: Infinity }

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

// The empty room the folded list has above its first heading and under its last one.
export function padding(): { above: number; below: number } | null {
  return moving()
}

// What scrolls above the first heading: its height is where the folded headings start.
export function aboveHeadings(ref: Cell['ref']) {
  header = ref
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

// The place under the finger now. The folded headings sit one height apart under what scrolls above them, so it
// needs no reading and holds while they still slide; without that height it is read from the mounted headings.
function slotNow(held: Moving): number | undefined {
  if (headerHeight === null) {
    return read === shifts ? slotAt(edges, movable(), held.key, top(held.y), HEADING) : undefined
  }
  const first = headerHeight + held.above + HEADING / 2
  const others = movable().length - 1
  return Math.min(others, Math.max(0, Math.ceil((top(held.y) - first) / HEADING)))
}

function place() {
  const held = moving()
  if (!held || !moved || Date.now() < still) {
    return
  }
  const slot = slotNow(held)
  if (slot !== undefined && slot !== held.slot) {
    still = reduceMotion() ? 0 : Date.now() + SLIDE_MS
    animate(SLIDE_MS)
    moving.set({ ...held, slot })
    if (phone) {
      Haptics.selection()
    }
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
  if (mine === grab && read === shifts) {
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
  const next = Math.min(scroll.max, creep.to, Math.max(0, creep.from, scroll.y + step))
  if (step !== 0 && next !== scroll.y && Math.sign(next - scroll.y) === Math.sign(step)) {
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
  const [box, row, head] = await Promise.all([around?.measure(), own?.ref()?.measure(), header?.()?.measure()])
  headerHeight = head?.bounds.size.height ?? headerHeight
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
  still = reduceMotion() ? 0 : Date.now() + FOLD_MS
  if (phone) {
    Haptics.impact('medium')
  }
  // The gap's place in the folded list is known before it folds: the headings above it, under what scrolls above
  // them all. Without that height the list folds where it is.
  const shown = y - hold - frame.top
  const rests = headerHeight === null ? null : headerHeight + slot * HEADING
  const above = rests === null ? 0 : Math.max(0, shown - rests)
  const headings = sessions().groups.length * HEADING
  creep = rests === null ? { from: 0, to: Infinity } : { from: Math.max(0, rests - slot * HEADING + above - EDGE), to: Math.max(0, rests - slot * HEADING + above + headings + EDGE - frame.height) }
  animate(FOLD_MS)
  landed.set(null)
  Core.beginGroupDrag()
  moving.set({ key: group.key, y: finger, slot, above, below: rests === null ? 0 : frame.height })
  if (rests !== null) {
    scroll.y = rests + above - shown
    ref()?.scrollToOffset({ offset: scroll.y, animated: false })
  }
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
// the project that was lifted and how far down the list's frame its gap showed, for the list to keep it there.
export function dropProject(commit: boolean): { key: string; at: number } | null {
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
  const slot = (commit && moved ? slotNow(held) : undefined) ?? held.slot
  const onto = commit && moved ? dropOnto(movable(), held.key, slot) : null
  animate(FOLD_MS)
  Core.endGroupDrag(held.key, onto)
  if (onto) {
    const lands = { ...held, slot }
    landed.set(lands)
    setTimeout(() => landed() === lands && landed.set(null), 1000)
  }
  moving.set(null)
  const gap = headerHeight === null ? held.y - hold - frame.top : headerHeight + held.above + slot * HEADING - scroll.y
  return { key: held.key, at: Math.min(Math.max(0, gap), Math.max(0, frame.height - HEADING)) }
}

// The lifted heading itself, drawn by the list's own component over the list, at the finger.
export function LiftedProject(props: { children: (group: SessionGroup) => JSX.Element }) {
  const group = () => sessions().groups.find((g) => g.key === moving()?.key)
  return (
    <If when={group()}>
      {(g) => (
        <View
          class="absolute inset-x-0"
          style={{ pointerEvents: 'none', height: HEADING, top: (moving()?.y ?? 0) - hold - frame.top }}
          testID="project-lifted"
        >
          <View class="absolute inset-x-2 bottom-0 top-3 rounded-2xl border border-border-strong bg-elevated shadow-lg" />
          {props.children(g())}
        </View>
      )}
    </If>
  )
}
