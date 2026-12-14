import type { CardFrame } from 'wd-core'

type Box = { pagePosition: { y: number }; bounds: { size: { height: number } } }
export type Cell = { ref: () => { measure(): Promise<Box | null | undefined> } | undefined; key: () => string }

// The mounted cards' frames along the list's content (`offset` is what a page y lacks to be one). A measurement
// answers a turn late: if the list moved meanwhile (`stamp` changed) or a cell shows another card by then, there is
// no reading (null) and the caller reads again.
export async function readFrames(cells: Iterable<Cell>, stamp: () => number, offset: () => number): Promise<CardFrame[] | null> {
  const at = stamp()
  const shift = offset()
  const seen = await Promise.all(
    [...cells].map(async (cell) => {
      const key = cell.key()
      return { cell, key, box: await cell.ref()?.measure() }
    }),
  )
  if (stamp() !== at || seen.some(({ cell, key }) => cell.key() !== key)) {
    return null
  }
  return seen.flatMap(({ key, box }) => (box ? [{ key, top: box.pagePosition.y + shift, height: box.bounds.size.height }] : []))
}
