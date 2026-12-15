import type { Cell } from './CardFrames'

// The gaps a lifted project can land in: the tops of the headings measured now, along the list's content, and the
// list's end (`END`, its footer) when no heading closes the projects.
export type Edge = { key: string; top: number }
export const END = ':end'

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

// The gap nearest `y` among those drawn inside `view` (the part of the content on screen), as the heading the
// project lands above: null is the end (`tail`), undefined is no gap, or the place `held` already has. A gap off
// screen is never offered, however near the only measured one is: its line could not be seen.
export function nearestGap(
  edges: Edge[],
  y: number,
  view: { top: number; bottom: number },
  keys: string[],
  tail: string,
  held: string,
): string | null | undefined {
  let best: { before: string | null; far: number } | undefined
  for (const edge of edges) {
    const before = keys.includes(edge.key) ? edge.key : edge.key === tail ? null : undefined
    const far = Math.abs(edge.top - y)
    if (before !== undefined && edge.top >= view.top && edge.top <= view.bottom && (!best || far < best.far)) {
      best = { before, far }
    }
  }
  if (!best || best.before === held || best.before === (keys[keys.indexOf(held) + 1] ?? null)) {
    return undefined
  }
  return best.before
}

// The gap a drop lands in is read when the finger lifts, never the one a move aimed at before the list last moved:
// up to `tries` readings, and a list that gives none lands nothing.
export async function settleGap<T>(read: () => Promise<Edge[] | null>, tries: number, pick: (edges: Edge[]) => T): Promise<T | undefined> {
  for (let n = 0; n < tries; n += 1) {
    const edges = await read()
    if (edges) {
      return pick(edges)
    }
  }
  return undefined
}
