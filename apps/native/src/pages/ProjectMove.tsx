import { effect, signal, Text, untracked, View, type JSX, type ListRef, type ScrollEvent, type ViewRef } from 'nsh'
import { Haptics } from 'nsh/mobile'
import { platform } from 'os'
import { Sessions as Core, type SessionGroup } from 'wd-core'
import { sessions } from '../store'
import type { Cell } from './CardFrames'

// Moving a project: a heading grabbed by its grip lifts and follows the finger over the list as it is. Nothing folds
// and nothing moves until the drop: the gap between two projects nearest the finger draws a line, and the drop puts
// the project there (`Sessions.moveGroup`, the core's `groupOrder`). The gaps are the tops of the headings drawn now,
// measured, and the list's end (`END`, its footer) when no Earlier heading closes the projects. A reading taken
// before the list last moved (`shifts`) places nothing, and the edge creep waits for the next one.
export const HEADING = 56
export const END = ':end'
const EDGE = 72
const STEP = 12
const SLOP = 4
const READS = 3

// `before`: the heading the project lands above, null for after the last one, undefined for its own place or no gap
// in reach.
type Moving = { key: string; y: number; before?: string | null }
type Edge = { key: string; top: number }

export const moving = signal<Moving | null>(null)

const cells = new Set<Cell>()
const frame = { top: 0, height: 0 }
const scroll = { y: 0, max: Infinity }
let edges: Edge[] = []
let list: (() => ListRef | undefined) | null = null
let timer: ReturnType<typeof setInterval> | null = null
let finger: number | null = null
let grab = 0
let from = 0
let moved = false
let ticks = 0
let surveying = false
let shifts = 0
let read = -1

const phone = platform() === 'ios' || platform() === 'android'

function shifted() {
  shifts += 1
  if (moving()) {
    void survey()
  }
}

// A mounted heading (or the list's footer, keyed `END`), so a move can ask where it is.
export function gap(mounted: Cell) {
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

export function scrolled(e: ScrollEvent) {
  scroll.y = e.offset.y
  scroll.max = Math.max(0, e.contentSize.height - e.size.height)
  shifted()
}

function movable(): string[] {
  return sessions()
    .groups.filter((g) => g.reorderable)
    .map((g) => g.key)
}

// The key that stands for the end of the projects: the heading that is not one of them, or the footer.
function tail(): string {
  return sessions().groups.find((g) => !g.reorderable)?.key ?? END
}

// The measured tops along the list's content. A cell without a frame only gives no gap; a list that moved while it
// was measured, or a cell that shows another heading by then, gives no reading.
async function reading(): Promise<Edge[] | null> {
  const at = shifts
  const shift = scroll.y - frame.top
  const seen = await Promise.all(
    [...cells].map(async (cell) => {
      const key = cell.key()
      const box = await cell
        .ref()
        ?.measure()
        .catch(() => null)
      return { cell, key, box }
    }),
  )
  if (at !== shifts || seen.some((s) => s.cell.key() !== s.key)) {
    return null
  }
  return seen.flatMap((s) => (s.box ? [{ key: s.key, top: s.box.pagePosition.y + shift }] : []))
}

function nearest(y: number, key: string): string | null | undefined {
  const keys = movable()
  const last = tail()
  let best: { before: string | null; far: number } | undefined
  for (const edge of edges) {
    const before = keys.includes(edge.key) ? edge.key : edge.key === last ? null : undefined
    const far = Math.abs(edge.top - y)
    if (before !== undefined && (!best || far < best.far)) {
      best = { before, far }
    }
  }
  if (!best || best.before === key || best.before === (keys[keys.indexOf(key) + 1] ?? null)) {
    return undefined
  }
  return best.before
}

function place() {
  const held = moving()
  if (!held || !moved || read !== shifts) {
    return
  }
  const before = nearest(held.y - frame.top + scroll.y, held.key)
  if (before !== held.before) {
    moving.set({ ...held, before })
    if (phone && before !== undefined) {
      Haptics.selection()
    }
  }
}

async function survey() {
  if (surveying) {
    return
  }
  surveying = true
  try {
    for (let tries = 0; moving() && read !== shifts && tries < READS; tries += 1) {
      const at = shifts
      const got = await reading()
      if (got && moving()) {
        edges = got
        read = at
      }
    }
  } finally {
    surveying = false
  }
  place()
}

// Near the list's top or bottom edge the list scrolls under the finger, one step per reading.
function tick() {
  const held = moving()
  if (!held) {
    return
  }
  ticks += 1
  if (ticks % 20 === 0) {
    read = -1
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

export async function lift(group: SessionGroup, y: number, around: ViewRef | undefined, ref: () => ListRef | undefined) {
  if (!group.reorderable || moving()) {
    return
  }
  const mine = ++grab
  finger = y
  const box = await around?.measure()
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
  edges = []
  read = -1
  ticks = 0
  if (phone) {
    Haptics.impact('medium')
  }
  moving.set({ key: group.key, y: finger })
  if (timer) {
    clearInterval(timer)
  }
  timer = setInterval(tick, 16)
  void survey()
}

export function track(y: number) {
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

// Puts the heading down; with `commit` at the gap its line shows. The answer is the project that moved, for the
// list to bring back into view.
export function drop(commit: boolean): string | null {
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
  moving.set(null)
  if (!commit || held.before === undefined) {
    return null
  }
  const keys = movable()
  const at = keys.indexOf(held.key)
  const to = held.before === null ? keys.length : keys.indexOf(held.before)
  const onto = to > at ? keys[to - 1] : keys[to]
  if (at < 0 || to < 0 || !onto || onto === held.key) {
    return null
  }
  Core.moveGroup(held.key, onto)
  return held.key
}

// Whether the lifted project lands above this heading, or at the list's end (`END`).
export function lands(key: string): boolean {
  const before = moving()?.before
  return before !== undefined && (before ?? tail()) === key
}

export function Line() {
  return <View class="absolute end-4 start-4 top-2 h-0.5 rounded-full bg-primary" style={{ pointerEvents: 'none' }} testID="project-drop-line" />
}

// The lifted heading, following the finger over the list.
export function Lifted(props: { glyph: (group: SessionGroup) => JSX.Element }) {
  const group = () => sessions().groups.find((g) => g.key === moving()?.key)
  return (
    <If when={group()}>
      {(g) => (
        <View
          class="absolute inset-x-2 flex-row items-center gap-2.5 rounded-2xl bg-elevated px-3 shadow-lg"
          style={{ pointerEvents: 'none', height: HEADING, top: (moving()?.y ?? 0) - frame.top - HEADING / 2 }}
          testID="project-lifted"
        >
          {props.glyph(g())}
          <Text class="line-clamp-1 shrink text-[15px] font-semibold text-foreground">{g().label}</Text>
        </View>
      )}
    </If>
  )
}
