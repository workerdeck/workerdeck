import type { Cell } from './CardFrames'

// A mounted heading's top along the list's content.
export type Edge = { key: string; top: number }

// `offset` is what a page y lacks to be one along the content. A cell without a frame only gives no gap; a list
// that moved while it was measured (`stamp` changed), or a cell that shows another heading by then, gives no reading.
export async function readEdges(cells: Iterable<Cell>, stamp: () => number, offset: () => number): Promise<Edge[] | null> {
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
  if (stamp() !== at || seen.some((s) => s.cell.key() !== s.key)) {
    return null
  }
  return seen.flatMap((s) => (s.box ? [{ key: s.key, top: s.box.pagePosition.y + shift }] : []))
}

// The place a lifted heading takes among the other projects (`keys` without `held`): it passes a neighbour when its
// top crosses that one's middle. The headings are read as they rest with the lifted one's gap closed, so the gap
// moving under an animation never changes the answer. Undefined without a measured neighbour.
export function slotAt(edges: Edge[], keys: string[], held: string, top: number, height: number): number | undefined {
  const others = keys.filter((key) => key !== held)
  const gap = edges.find((edge) => edge.key === held)?.top
  const rest = edges
    .filter((edge) => others.includes(edge.key))
    .map((edge) => ({ at: others.indexOf(edge.key), top: gap !== undefined && edge.top > gap ? edge.top - height : edge.top }))
    .sort((a, b) => a.at - b.at)
  if (rest.length === 0) {
    return undefined
  }
  const below = rest.find((row) => row.top + height / 2 >= top)
  return below ? below.at : rest.at(-1)!.at + 1
}

// What `Sessions.endGroupDrag` takes to put `held` at `slot` among the others: the heading it is dropped onto, landing
// after it further down and before it further up. Null when that is where it is.
export function dropOnto(keys: string[], held: string, slot: number): string | null {
  const from = keys.indexOf(held)
  const others = keys.filter((key) => key !== held)
  if (from < 0 || slot === from) {
    return null
  }
  return (slot > from ? others[slot - 1] : others[slot]) ?? null
}
