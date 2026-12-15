import { View, type GestureResponderEvent } from 'nsh'

// The finger on a grip, by its touch id: a drag follows that finger alone and ends with it, whatever other fingers
// do meanwhile. The row lifts once the finger has rested on the grip for `HOLD_MS`: one that travels past `SLOP`
// first lifts nothing for as long as it stays down, so a swipe that starts on a grip moves no row.
const HOLD_MS = 250
const SLOP = 10

let held: number | null = null
let lifted = false
let rest: ReturnType<typeof setTimeout> | null = null
let from = { x: 0, y: 0 }
let at = 0
let over: (commit: boolean) => void = () => {}

function settle() {
  if (rest) {
    clearTimeout(rest)
    rest = null
  }
}

function end(commit: boolean) {
  if (held !== null) {
    held = null
    settle()
    if (lifted) {
      lifted = false
      over(commit)
    }
  }
}

// Whether the finger's move is a lifted row's to follow: before the lift it only says where the finger rests, or
// that it has left.
function follows(x: number, y: number) {
  if (rest) {
    if (Math.abs(x - from.x) > SLOP || Math.abs(y - from.y) > SLOP) {
      settle()
    } else {
      at = y
    }
  }
  return lifted
}

function ours(touch: { identifier: number }) {
  return touch.identifier === held
}

// Ends the drag in hand with nothing moved: the screen that holds the grips is going.
export function letGo() {
  end(false)
}

// What the view around the list hears of the grip's finger: its moves (`move`) and its end (`done`, with whether the
// drag counts). The raw events reach it when the grip's cell is gone. An event that shows the finger is no longer
// down without having said so (it lifted in an event this view never heard) ends the drag uncommitted, so a later
// touch cannot commit it.
export function gripTouches(on: { move: (y: number) => void; done: (commit: boolean) => void }) {
  over = on.done
  const down = (e: GestureResponderEvent) => e.touches.some(ours)
  const changed = (e: GestureResponderEvent) => e.changedTouches.some(ours)
  return {
    onTouchStart: (e: GestureResponderEvent) => void (down(e) || end(false)),
    onTouchMove: (e: GestureResponderEvent) => {
      const finger = e.touches.find(ours)
      if (finger) {
        if (follows(finger.pageX, finger.pageY)) {
          on.move(finger.pageY)
        }
      } else {
        end(false)
      }
    },
    onTouchEnd: (e: GestureResponderEvent) => (changed(e) ? end(true) : void (down(e) || end(false))),
    onTouchCancel: (e: GestureResponderEvent) => void ((changed(e) || !down(e)) && end(false)),
  }
}

// The handle at the screen's leading edge: a faint bar in the row's own padding, held to move the row.
// It takes the touch as it lands and keeps it: a responder holds off only the scroll views around it, so it has to
// sit inside the list for the list to stay still under the finger, from the first point and through the hold. It
// hears its own finger lift or be taken too, for when the view around hears neither.
export function Grip(props: { label: string; testID: string; bar?: string; onGrab: (y: number) => void }) {
  return (
    <View
      class="absolute inset-y-0 start-0 w-5 items-center justify-center"
      accessibilityLabel={props.label}
      onStartShouldSetResponder={() => true}
      onResponderGrant={(e) => {
        end(false)
        const mine = e.identifier
        held = mine
        from = { x: e.pageX, y: e.pageY }
        at = e.pageY
        rest = setTimeout(() => {
          rest = null
          if (held === mine) {
            lifted = true
            props.onGrab(at)
          }
        }, HOLD_MS)
        return true
      }}
      onResponderTerminationRequest={() => false}
      onResponderEnd={(e) => void (e.changedTouches.some(ours) && end(true))}
      onResponderTerminate={() => end(false)}
      testID={props.testID}
    >
      <GripBar class={props.bar} />
    </View>
  )
}

export function GripBar(props: { class?: string }) {
  return <View class={`h-4 w-[3px] rounded-full bg-fg-4 opacity-40 ${props.class ?? ''}`} />
}
