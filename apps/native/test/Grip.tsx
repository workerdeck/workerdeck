import { mount, signal, Text, View } from 'nsh'
import { Window } from 'nsh/desktop'
import { Grip, gripTouches } from '../src/pages/Grip'

// The grip as the Agents list holds it: inside a view that hears its finger (`gripTouches`). That view also wants
// every moving touch, as a careless container would, and a listening view sits outside it, where a second finger's
// events never reach it.
mount(() => {
  const grip = signal('not grabbed')
  const around = signal('not asked')
  const at = signal('no moves')
  const ends = signal<string[]>([])
  const taken = signal('not taken')
  const touches = gripTouches({
    move: (y) => at.set(`finger at ${Math.round(y)}`),
    done: (commit) => ends.set([...ends(), commit ? 'dropped' : 'cancelled']),
  })
  return (
    <Window id="main">
      <View class="flex-1">
        <View class="h-16" testID="outside" onTouchStart={() => {}} />
        <View
          class="flex-1"
          onMoveShouldSetResponderCapture={() => true}
          onResponderGrant={() => (around.set('around took the touch'), true)}
          onResponderReject={() => around.set('around was refused')}
          {...touches}
        >
          <Text>{grip()}</Text>
          <Text>{taken()}</Text>
          <Text>{around()}</Text>
          <Text>{at()}</Text>
          <Text>{ends().length > 0 ? ends().join(', ') : 'holding'}</Text>
          <View class="h-16">
            <Grip label="Move row" testID="grip" row="row" onGrab={(y) => (grip.set('grabbed'), taken.set(`taken at ${Math.round(y)}`))} />
          </View>
          <View class="h-16" testID="row" onTouchStart={() => {}} />
        </View>
      </View>
    </Window>
  )
})
