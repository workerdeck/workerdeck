import { NEARBY_CHARS, type NearbyText } from '@workerdeck/protocol'

export function nearbyText(element: Element, path = '', caret = 0): NearbyText {
  const own = element.textContent ?? ''
  let around = element
  while (around.parentElement && (around.textContent?.length ?? 0) < own.length + 2 * NEARBY_CHARS) {
    around = around.parentElement
  }
  const before = document.createRange()
  before.selectNodeContents(around)
  before.setEndBefore(element)
  const after = document.createRange()
  after.selectNodeContents(around)
  after.setStartAfter(element)
  const clicked = own.lastIndexOf(path, caret)
  const at = path === '' ? -1 : clicked === -1 ? own.indexOf(path) : clicked
  const [head, tail] = at === -1 ? ['', ''] : [own.slice(0, at), own.slice(at + path.length)]
  return { before: (before.toString() + head).slice(-NEARBY_CHARS), after: (tail + after.toString()).slice(0, NEARBY_CHARS) }
}
