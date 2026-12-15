import { View, type GestureResponderEvent } from 'nsh'

// The finger on a grip, by its touch id: a drag follows that finger alone and ends with it, whatever other fingers
// do meanwhile.
let held: number | null = null
let over: (commit: boolean) => void = () => {}

function end(commit: boolean) {
  if (held !== null) {
    held = null
    over(commit)
  }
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
        on.move(finger.pageY)
      } else {
        end(false)
      }
    },
    onTouchEnd: (e: GestureResponderEvent) => (changed(e) ? end(true) : void (down(e) || end(false))),
    onTouchCancel: (e: GestureResponderEvent) => void ((changed(e) || !down(e)) && end(false)),
  }
}

// The handle at the screen's leading edge: a faint bar in the row's own padding, grabbed to move the row at once.
// It takes the touch as it lands and keeps it: a responder holds off only the scroll views around it, so it has to
// sit inside the list for the list to stay still under the finger. It hears its own finger lift or be taken too,
// for when the view around hears neither.
export function Grip(props: { label: string; testID: string; bar?: string; onGrab: (y: number) => void }) {
  return (
    <View
      class="absolute inset-y-0 start-0 w-5 items-center justify-center"
      accessibilityLabel={props.label}
      onStartShouldSetResponder={() => true}
      onResponderGrant={(e) => {
        end(false)
        held = e.identifier
        props.onGrab(e.pageY)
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
