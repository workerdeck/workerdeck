import { mount, signal, Text, View } from 'nsh'
import { Window } from 'nsh/desktop'
import type { Cell } from '../src/pages/CardFrames'
import { END, nearestGap, readEdges, settleGap, type Edge } from '../src/pages/ProjectGaps'
import { Button } from '../src/ui'

// Projects A to D, A lifted; the headings of C and D and the list's end are mounted, 800 points of the content show.
mount(() => {
  const said = signal('nothing')
  const tops: Record<string, number> = { C: 300, D: 700, [END]: 2000 }
  let stamp = 0
  let scroll = 0
  let recycled = false
  let finger = 320
  let pending: (() => void)[] = []
  const cell = (key: string): Cell => ({
    key: () => key,
    ref: () => ({
      measure: () =>
        new Promise((done) =>
          pending.push(() => done(recycled && key !== END ? null : { pagePosition: { y: tops[key]! - scroll }, bounds: { size: { height: 56 } } })),
        ),
    }),
  })
  const cells = [cell('C'), cell('D'), cell(END)]
  const read = () => readEdges(cells, () => stamp, () => scroll)
  const pick = (edges: Edge[]) => nearestGap(edges, finger + scroll, { top: scroll, bottom: scroll + 800 }, ['A', 'B', 'C', 'D'], END, 'A')
  const tell = (how: string, gap: string | null | undefined) => said.set(gap === undefined ? `${how}: no gap` : gap === null ? `${how}: the end` : `${how}: before ${gap}`)
  const move = (by: number) => {
    stamp += 1
    scroll += by
  }
  return (
    <Window id="main">
      <View class="flex-1 justify-end">
        <Text>{said()}</Text>
        <Button label="Aim" onPress={() => void read().then((edges) => (edges ? tell('aimed', pick(edges)) : said.set('no reading')))} />
        <Button label="Drop" onPress={() => void settleGap(read, 2, pick).then((gap) => tell('dropped', gap))} />
        <Button label="Scroll" onPress={() => move(400)} />
        <Button label="Scroll to the end" onPress={() => move(1500 - scroll)} />
        <Button label="Recycle" onPress={() => (recycled = true)} />
        <Button label="Answer" onPress={() => pending.splice(0).forEach((answer) => answer())} />
      </View>
    </Window>
  )
})
