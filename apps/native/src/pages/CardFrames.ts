import type { CardFrame } from 'wd-core'

type Box = { pagePosition: { y: number }; bounds: { size: { height: number } } }
export type Cell = { ref: () => { measure(): Promise<Box | null | undefined> } | undefined; key: () => string }

// The mounted cards' frames along the list's content (`offset` is what a page y lacks to be one). A measurement
// answers a turn late: if the list moved meanwhile (`stamp` changed) or a cell shows another card by then, there is
// no reading (null) and the caller reads again. One cell without a frame (no view yet, a measure that fails) voids
// the reading too: a card left out would read as a gap under the finger.
export async function readFrames(cells: Iterable<Cell>, stamp: () => number, offset: () => number): Promise<CardFrame[] | null> {
  const at = stamp()
  const shift = offset()
  const seen = await Promise.all(
    [...cells].map(async (cell) => {
      const key = cell.key()
      const box = await cell
        .ref()
        ?.measure()
        .catch(() => null)
      return { cell, key, box }
    }),
  )
  const frames: CardFrame[] = []
  for (const { cell, key, box } of seen) {
    if (!box || cell.key() !== key) {
      return null
    }
    frames.push({ key, top: box.pagePosition.y + shift, height: box.bounds.size.height })
  }
  return stamp() === at ? frames : null
}
