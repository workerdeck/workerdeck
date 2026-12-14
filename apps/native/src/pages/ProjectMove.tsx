import { signal, Text, View, type JSX, type ListRef, type ScrollEvent, type ViewRef } from 'nsh'
import { Haptics } from 'nsh/mobile'
import { platform } from 'os'
import { Sessions as Core, type SessionGroup } from 'wd-core'
import { sessions } from '../store'

// Moving a project: a heading grabbed by its grip lifts, the list folds to its headings alone (the core's group
// drag), and the heading under the lifted one gives its place (`Sessions.moveGroup`, the core's `groupOrder`). Every
// heading is HEADING tall and the movable ones come first, so the slot is arithmetic from the grab: the folded list
// is scrolled to put the grabbed heading's slot under the finger, and what the scroll's ends keep it from reaching is
// `anchor`, which the lifted heading and the slot both carry. A grab that never moves therefore changes nothing: the
// edge creep waits for the finger's first real move, and once the list can scroll no further it works the anchor off,
// so the lifted heading still reaches the first and the last slot.
export const HEADING = 56
// The list's bottom padding past the safe area (its `contentClass`).
const FOOT = 64
const EDGE = 72
const STEP = 12
const SLOP = 4

export const moving = signal<{ key: string; y: number } | null>(null)

const frame = { top: 0, height: 0 }
const scroll = { y: 0, max: 0 }
let header = 0
let anchor = 0
let list: (() => ListRef | undefined) | null = null
let timer: ReturnType<typeof setInterval> | null = null
// The finger of the grab in hand, and which grab that is: the list's frame is measured before the heading lifts, and
// the finger may move, lift, or grab another heading meanwhile.
let finger: number | null = null
let grab = 0
let from = 0
let moved = false

const phone = platform() === 'ios' || platform() === 'android'

function movable(): SessionGroup[] {
  return sessions().groups.filter((g) => g.reorderable)
}

export function setHeader(height: number) {
  header = height
}

// While a heading moves the offset is this module's own: the fold and the creep set it.
export function scrolled(e: ScrollEvent) {
  if (!moving()) {
    scroll.y = e.offset.y
  }
}

// The lifted heading's centre in the folded content.
function centre(y: number) {
  return y + anchor - frame.top + scroll.y - header
}

function place(y: number) {
  const held = moving()
  const keys = movable().map((g) => g.key)
  if (!held || keys.length === 0) {
    return
  }
  const under = keys[Math.min(keys.length - 1, Math.max(0, Math.floor(centre(y) / HEADING)))]
  if (under !== undefined && under !== held.key) {
    Core.moveGroup(held.key, under)
    if (phone) {
      Haptics.selection()
    }
  }
}

// Near the list's top or bottom edge the list scrolls under the finger, and the slot follows.
function creep() {
  const held = moving()
  if (!held || !moved) {
    return
  }
  const step = held.y < frame.top + EDGE ? -STEP : held.y > frame.top + frame.height - EDGE ? STEP : 0
  if (step === 0) {
    return
  }
  const next = Math.min(scroll.max, Math.max(0, scroll.y + step))
  if (next !== scroll.y) {
    scroll.y = next
    list?.()?.scrollToOffset({ offset: next, animated: false })
  } else if (anchor * step < 0) {
    anchor = step > 0 ? Math.min(0, anchor + step) : Math.max(0, anchor + step)
    moving.set({ key: held.key, y: held.y })
  } else {
    return
  }
  place(held.y)
}

export async function lift(group: SessionGroup, y: number, around: ViewRef | undefined, ref: () => ListRef | undefined, foot: number) {
  const index = movable().findIndex((g) => g.key === group.key)
  if (index < 0 || moving()) {
    return
  }
  const mine = ++grab
  finger = y
  const measured = await around?.measure()
  if (mine !== grab) {
    return
  }
  if (!measured || finger === null) {
    finger = null
    return
  }
  frame.top = measured.pagePosition.y
  frame.height = measured.bounds.size.height
  list = ref
  const slot = header + index * HEADING + HEADING / 2
  const content = header + sessions().groups.length * HEADING + foot + FOOT
  scroll.max = Math.max(0, content - frame.height)
  scroll.y = Math.min(scroll.max, Math.max(0, slot - (y - frame.top)))
  anchor = frame.top + slot - scroll.y - y
  from = y
  moved = Math.abs(finger - y) >= SLOP
  if (phone) {
    Haptics.impact('medium')
  }
  Core.setGroupDrag(true)
  moving.set({ key: group.key, y: finger })
  const folded = scroll.y
  setTimeout(() => mine === grab && ref()?.scrollToOffset({ offset: folded, animated: false }), 0)
  if (timer) {
    clearInterval(timer)
  }
  timer = setInterval(creep, 16)
  place(finger)
}

export function track(y: number) {
  if (finger !== null) {
    finger = y
  }
  const held = moving()
  if (held && held.y !== y) {
    moved ||= Math.abs(y - from) >= SLOP
    moving.set({ key: held.key, y })
    place(y)
  }
}

// Ends the move where it is; the answer is the heading that moved, for the list to bring back into view.
export function drop(): string | null {
  grab += 1
  finger = null
  const held = moving()
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  if (!held) {
    return null
  }
  moving.set(null)
  Core.setGroupDrag(false)
  return held.key
}

// The lifted heading, following the finger over the list.
export function Lifted(props: { glyph: (group: SessionGroup) => JSX.Element }) {
  const group = () => sessions().groups.find((g) => g.key === moving()?.key)
  return (
    <If when={group()}>
      {(g) => (
        <View
          class="absolute inset-x-2 flex-row items-center gap-2.5 rounded-2xl bg-elevated px-3 shadow-lg"
          style={{ pointerEvents: 'none', height: HEADING, top: (moving()?.y ?? 0) + anchor - frame.top - HEADING / 2 }}
          testID="project-lifted"
        >
          {props.glyph(g())}
          <Text class="line-clamp-1 shrink text-[15px] font-semibold text-foreground">{g().label}</Text>
        </View>
      )}
    </If>
  )
}
