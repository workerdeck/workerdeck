import { View } from 'nsh'

// The handle at the screen's leading edge: a faint bar in the row's own padding, grabbed to move the row at once.
// It takes the touch as it lands and keeps it: a responder holds off only the scroll views around it, so it has to
// sit inside the list for the list to stay still under the finger. The moves are heard by whoever listens around it.
export function Grip(props: { label: string; testID: string; bar?: string; onGrab: (y: number) => void }) {
  return (
    <View
      class="absolute inset-y-0 start-0 w-5 items-center justify-center"
      accessibilityLabel={props.label}
      onStartShouldSetResponder={() => true}
      onResponderGrant={(e) => (props.onGrab(e.pageY), true)}
      onResponderTerminationRequest={() => false}
      testID={props.testID}
    >
      <View class={`h-4 w-[3px] rounded-full bg-fg-4 opacity-40 ${props.bar ?? ''}`} />
    </View>
  )
}
