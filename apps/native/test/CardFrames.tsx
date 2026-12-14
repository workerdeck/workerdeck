import { mount, signal, Text, View } from 'nsh'
import { Window } from 'nsh/desktop'
import { readFrames, type Cell } from '../src/pages/CardFrames'
import { Button } from '../src/ui'

mount(() => {
  const said = signal('nothing')
  const box = { pagePosition: { y: 300 }, bounds: { size: { height: 52 } } }
  let stamp = 0
  let shown = 'B'
  let answer: (() => void) | null = null
  const measure = () => new Promise<typeof box>((done) => (answer = () => done(box)))
  const cells: Cell[] = [{ key: () => shown, ref: () => ({ measure }) }]
  const read = async () => {
    const frames = await readFrames(cells, () => stamp, () => 100)
    said.set(frames ? frames.map((f) => `${f.key} at ${f.top}, ${f.height} high`).join('; ') : 'no reading')
  }
  return (
    <Window id="main">
      <View class="flex-1 justify-end">
        <Text>{said()}</Text>
        <Button label="Read" onPress={() => void read()} />
        <Button label="Recycle" onPress={() => (shown = 'C')} />
        <Button label="Scroll" onPress={() => (stamp += 1)} />
        <Button label="Answer" onPress={() => answer?.()} />
      </View>
    </Window>
  )
})
