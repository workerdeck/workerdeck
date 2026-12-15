import { mount, signal, Text, View } from 'nsh'
import { Window } from 'nsh/desktop'
import { Grip } from '../src/pages/Grip'

// A view around the grip that wants every moving touch, as a careless container would: the grip must already hold
// the touch and refuse to hand it over.
mount(() => {
  const grip = signal('not grabbed')
  const around = signal('not asked')
  const moves = signal(0)
  return (
    <Window id="main">
      <View
        class="flex-1"
        onMoveShouldSetResponderCapture={() => true}
        onResponderGrant={() => (around.set('around took the touch'), true)}
        onResponderReject={() => around.set('around was refused')}
        onTouchMove={() => moves.set(moves() + 1)}
      >
        <Text>{grip()}</Text>
        <Text>{around()}</Text>
        <Text>{moves() > 0 ? 'around heard the moves' : 'no moves'}</Text>
        <View class="h-16">
          <Grip label="Move row" testID="grip" onGrab={() => grip.set('grabbed')} />
        </View>
      </View>
    </Window>
  )
})
