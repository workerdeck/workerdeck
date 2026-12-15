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
  let lose: (() => void) | null = null
  let fail: (() => void) | null = null
  const measure = () =>
    new Promise<typeof box | null>((done, refuse) => {
      answer = () => done(box)
      lose = () => done(null)
      fail = () => refuse(new Error('no view'))
    })
  const above = { pagePosition: { y: 200 }, bounds: { size: { height: 64 } } }
  const cells: Cell[] = [
    { key: () => 'A', ref: () => ({ measure: () => Promise.resolve(above) }) },
    { key: () => shown, ref: () => ({ measure }) },
  ]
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
        <Button label="Lose" onPress={() => lose?.()} />
        <Button label="Fail" onPress={() => fail?.()} />
      </View>
    </Window>
  )
})
