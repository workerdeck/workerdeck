import { List, mount, signal, Text, View } from 'nsh'
import { Window } from 'nsh/desktop'
import { Grip, gripTouches } from '../src/pages/Grip'

type Row = { key: string; grip: boolean }

// Grips in a list whose rows change under a resting finger, as a poll changes the Agents list: a second finger on
// one of the views above swaps the first row for another (its cell is reused), removes it, or takes its grip away.
mount(() => {
  const rows = signal<Row[]>([
    { key: 'A', grip: true },
    { key: 'B', grip: true },
  ])
  const grabbed = signal('not grabbed')
  const touches = gripTouches({ move: () => {}, done: () => {} })
  const change = (id: string, next: Row[]) => <View class="h-10" testID={id} onTouchStart={() => rows.set(next)} />
  return (
    <Window id="main">
      <View class="flex-1">
        {change('swap', [
          { key: 'C', grip: true },
          { key: 'B', grip: true },
        ])}
        {change('remove', [{ key: 'B', grip: true }])}
        {change('bar', [
          { key: 'A', grip: false },
          { key: 'B', grip: true },
        ])}
        <Text>{grabbed()}</Text>
        <View class="flex-1" {...touches}>
          <List each={rows()} keyExtractor={(row) => row.key} estimatedItemSize={64} class="flex-1">
            {(row) => (
              <View class="h-16">
                <Text>{`row ${row().key}`}</Text>
                <If when={row().grip}>
                  <Grip label="Move row" testID={`grip-${row().key}`} row={row().key} onGrab={() => grabbed.set(`grabbed ${row().key}`)} />
                </If>
              </View>
            )}
          </List>
        </View>
      </View>
    </Window>
  )
})
