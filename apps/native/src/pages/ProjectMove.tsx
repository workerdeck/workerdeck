import { effect, signal, Text, untracked, View, type JSX, type ListRef, type ScrollEvent, type ViewRef } from 'nsh'
import { Haptics } from 'nsh/mobile'
import { platform } from 'os'
import { Sessions as Core, type SessionGroup } from 'wd-core'
import { sessions } from '../store'
import type { Cell } from './CardFrames'
import { END, nearestGap, readEdges, settleGap, type Edge } from './ProjectGaps'

// Moving a project: a heading grabbed by its grip lifts and follows the finger over the list as it is. Nothing folds
// and nothing moves until the drop: the gap between two projects nearest the finger draws a line (`ProjectGaps`),
// among the gaps on screen. A reading taken before the list last moved (`shifts`) or for an earlier grab places
// nothing, and the edge creep waits for the next one. The line is only what a move last read: the drop reads the
// list once more and puts the project at the gap the finger is nearest then (`Sessions.moveGroup`, the core's
// `groupOrder`), or nowhere.
export const HEADING = 56
// The line sits this far under the top of the gap it marks, and has to show.
const LINE = 10
const EDGE = 72
const STEP = 12
const SLOP = 4
const READS = 3

// `before`: the heading the project lands above, null for after the last one, undefined for its own place or no gap
// in reach. `down`: the finger has lifted and the drop is being read; the list keeps the shape it had under the
// drag until then (what leaves it while a project moves stays out), so the gaps are read where the line showed them.
type Moving = { key: string; y: number; before?: string | null; down?: boolean }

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
let settling = false
let shifts = 0
let read = -1

const phone = platform() === 'ios' || platform() === 'android'

function shifted() {
  shifts += 1
  if (moving() && !moving()?.down) {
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

function reading() {
  return readEdges(cells, () => shifts, () => scroll.y - frame.top)
}

function nearest(found: Edge[], y: number, key: string) {
  const top = scroll.y
  return nearestGap(found, y - frame.top + top, { top, bottom: top + frame.height - LINE }, movable(), tail(), key)
}

function place() {
  const held = moving()
  if (!held || held.down || !moved || read !== shifts) {
    return
  }
  const before = nearest(edges, held.y, held.key)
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
  const mine = grab
  try {
    for (let tries = 0; moving() && mine === grab && read !== shifts && tries < READS; tries += 1) {
      const at = shifts
      const got = await reading()
      if (got && moving() && mine === grab) {
        edges = got
        read = at
      }
    }
  } finally {
    surveying = false
  }
  const held = moving()
  if (held && !held.down && mine === grab && read !== shifts && held.before !== undefined) {
    moving.set({ ...held, before: undefined })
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
  if (!group.reorderable || moving() || settling) {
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
  if (held && !held.down && held.y !== y) {
    moved ||= Math.abs(y - from) >= SLOP
    moving.set({ ...held, y })
    place()
  }
}

// Puts the heading down; with `commit` at the gap nearest the finger in a reading taken now. The answer is the
// project that moved, for the list to bring back into view.
export async function drop(commit: boolean): Promise<string | null> {
  grab += 1
  finger = null
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  const held = moving()
  if (!held || held.down) {
    return null
  }
  if (!commit || !moved) {
    moving.set(null)
    return null
  }
  moving.set({ key: held.key, y: held.y, down: true })
  settling = true
  try {
    const before = await settleGap(reading, READS, (found) => nearest(found, held.y, held.key))
    const keys = movable()
    const at = keys.indexOf(held.key)
    const to = before === null ? keys.length : before === undefined ? -1 : keys.indexOf(before)
    const onto = to > at ? keys[to - 1] : keys[to]
    if (at < 0 || to < 0 || !onto || onto === held.key) {
      return null
    }
    Core.moveGroup(held.key, onto)
    return held.key
  } finally {
    settling = false
    moving.set(null)
  }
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
  const group = () => (moving()?.down ? undefined : sessions().groups.find((g) => g.key === moving()?.key))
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
