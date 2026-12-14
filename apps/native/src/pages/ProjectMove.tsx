import { signal, Text, View, type JSX, type ListRef, type ScrollEvent, type ViewRef } from 'nsh'
import { Haptics } from 'nsh/mobile'
import { platform } from 'os'
import { Sessions as Core, type SessionGroup } from 'wd-core'
import { sessions } from '../store'

// Moving a project: a heading grabbed by its grip lifts, the list folds to its headings alone, and the heading under the finger
// gives its place (`Sessions.moveGroup`, the core's `groupOrder`). Every heading is HEADING tall, so the slot under
// the finger is arithmetic over the list's frame, its header and its scroll offset; no row is measured.
export const HEADING = 56
const EDGE = 72
const STEP = 12

export const moving = signal<{ key: string; y: number } | null>(null)

const frame = { top: 0, height: 0 }
const scroll = { y: 0, max: 0 }
let header = 0
let list: (() => ListRef | undefined) | null = null
let timer: ReturnType<typeof setInterval> | null = null
// The finger since the grab: the list's frame is measured before the heading lifts, and the finger may move or lift meanwhile.
let finger: number | null = null

const phone = platform() === 'ios' || platform() === 'android'

export function setHeader(height: number) {
  header = height
}

export function scrolled(e: ScrollEvent) {
  scroll.y = e.offset.y
  scroll.max = Math.max(0, e.contentSize.height - e.size.height)
}

function place(y: number) {
  const held = moving()
  if (!held) {
    return
  }
  const groups = sessions().groups
  const slot = Math.min(groups.length - 1, Math.max(0, Math.floor((y - frame.top + scroll.y - header) / HEADING)))
  const under = groups[slot]
  if (under && under.reorderable && under.key !== held.key) {
    Core.moveGroup(held.key, under.key)
    if (phone) {
      Haptics.selection()
    }
  }
}

// Near the list's top or bottom edge the list scrolls under the finger, and the slot follows.
function creep() {
  const held = moving()
  if (!held) {
    return
  }
  const step = held.y < frame.top + EDGE ? -STEP : held.y > frame.top + frame.height - EDGE ? STEP : 0
  const next = Math.min(scroll.max, Math.max(0, scroll.y + step))
  if (step !== 0 && next !== scroll.y) {
    scroll.y = next
    list?.()?.scrollToOffset({ offset: next, animated: false })
    place(held.y)
  }
}

export async function lift(group: SessionGroup, y: number, around: ViewRef | undefined, ref: () => ListRef | undefined) {
  if (!group.reorderable || moving() || finger !== null) {
    return
  }
  finger = y
  const measured = await around?.measure()
  if (!measured || finger === null) {
    finger = null
    return
  }
  frame.top = measured.pagePosition.y
  frame.height = measured.bounds.size.height
  list = ref
  if (phone) {
    Haptics.impact('medium')
  }
  moving.set({ key: group.key, y: finger })
  timer = setInterval(creep, 16)
  place(finger)
}

export function track(y: number) {
  if (finger !== null) {
    finger = y
  }
  const held = moving()
  if (held && held.y !== y) {
    moving.set({ key: held.key, y })
    place(y)
  }
}

// Ends the move where it is; the answer is the heading that moved, for the list to bring back into view.
export function drop(): string | null {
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
