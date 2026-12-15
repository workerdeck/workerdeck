import type { Edge } from './ProjectGaps'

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

// Where the gap's own top is along the content once it shows at `slot`.
export function slotTop(edges: Edge[], keys: string[], held: string, slot: number, height: number): number | undefined {
  const others = keys.filter((key) => key !== held)
  const gap = edges.find((edge) => edge.key === held)?.top
  const rest = (key: string | undefined) => {
    const top = edges.find((edge) => edge.key === key)?.top
    return top === undefined ? undefined : gap !== undefined && top > gap ? top - height : top
  }
  const next = rest(others[slot])
  const last = rest(others[slot - 1])
  return next ?? (last === undefined ? undefined : last + height)
}

// What `Sessions.moveGroup` takes to put `held` at `slot` among the others: the heading it is dropped onto, landing
// after it further down and before it further up. Null when that is where it is.
export function dropOnto(keys: string[], held: string, slot: number): string | null {
  const from = keys.indexOf(held)
  const others = keys.filter((key) => key !== held)
  if (from < 0 || slot === from) {
    return null
  }
  return (slot > from ? others[slot - 1] : others[slot]) ?? null
}
