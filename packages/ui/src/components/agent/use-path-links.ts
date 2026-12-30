import { useEffect, type RefObject } from 'react'
import { nearbyText } from '../../lib/nearby-text.ts'
import { matchPath, type PathHit } from '../../lib/path-match.ts'

export type { PathHit } from '../../lib/path-match.ts'

const LINKISH = 'wd-path-link'

const COVERAGE = 0.6

// A markdown link carries its own target and line, which its label may not.
const OWN_TARGET = '[data-link-target]'

function hitFor(element: HTMLElement | undefined, caret?: number): PathHit | undefined {
  if (!element || element.closest(OWN_TARGET)) {
    return undefined
  }
  const inCode = element.closest('code') !== null
  const text = element.textContent ?? ''
  const hit = matchPath(text, inCode, caret)
  if (!hit) {
    return undefined
  }
  if (!inCode && hit.length < text.trim().length * COVERAGE) {
    return undefined
  }
  return { path: hit.path, line: hit.line }
}

function offsetAt(element: HTMLElement, { clientX, clientY }: MouseEvent): number | undefined {
  const caret = document.caretRangeFromPoint?.(clientX, clientY)
  if (!caret || !element.contains(caret.startContainer)) {
    return undefined
  }
  const before = document.createRange()
  before.selectNodeContents(element)
  before.setEnd(caret.startContainer, caret.startOffset)
  return before.toString().length
}

export function usePathLinks({
  container,
  onOpen,
  enabled = true,
  ignore,
}: {
  container: RefObject<HTMLElement | null>
  onOpen: (hit: PathHit) => void
  enabled?: boolean
  ignore?: string
}) {
  useEffect(() => {
    const root = container.current
    if (!root || !enabled) {
      return
    }
    const excluded = (element: HTMLElement | undefined) =>
      ignore !== undefined && element?.closest(ignore) !== null && element !== undefined

    let marked: HTMLElement | undefined
    const unmark = () => {
      marked?.classList.remove(LINKISH)
      marked = undefined
    }

    const onClick = (event: MouseEvent) => {
      if (!event.metaKey && !event.ctrlKey) {
        return
      }
      const target = event.target instanceof HTMLElement ? event.target : undefined
      if (excluded(target)) {
        return
      }
      const caret = target && offsetAt(target, event)
      const hit = hitFor(target, caret)
      if (!hit || !target) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      unmark()
      onOpen({ ...hit, near: nearbyText(target, hit.path, caret) })
    }

    const onMove = (event: MouseEvent) => {
      if (!event.metaKey && !event.ctrlKey) {
        return unmark()
      }
      const element = event.target instanceof HTMLElement ? event.target : undefined
      if (element === marked) {
        return
      }
      unmark()
      if (!element || excluded(element) || !hitFor(element)) {
        return
      }
      marked = element
      element.classList.add(LINKISH)
    }

    const onKey = (event: KeyboardEvent) => {
      if (!event.metaKey && !event.ctrlKey) {
        unmark()
      }
    }

    root.addEventListener('click', onClick, true)
    root.addEventListener('mousemove', onMove)
    document.addEventListener('keydown', onKey)
    document.addEventListener('keyup', onKey)
    window.addEventListener('blur', unmark)
    return () => {
      unmark()
      root.removeEventListener('click', onClick, true)
      root.removeEventListener('mousemove', onMove)
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('keyup', onKey)
      window.removeEventListener('blur', unmark)
    }
  }, [container, onOpen, enabled, ignore])
}
