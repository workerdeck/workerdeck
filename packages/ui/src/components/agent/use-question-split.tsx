import { useLayoutEffect, useState, type RefObject } from 'react'
import { Splitter } from '../ui/Splitter.tsx'

const storageKey = 'workerdeck.questionWidth'
const defaultWidth = 420
const minWidth = 320

function savedWidth() {
  try {
    const width = Number(localStorage.getItem(storageKey))
    return Number.isFinite(width) && width > 0 ? width : defaultWidth
  } catch {
    return defaultWidth
  }
}

export function useQuestionSplit(panel: RefObject<HTMLDivElement | null>, active: boolean) {
  const [available, setAvailable] = useState(0)
  const [preferred, setPreferred] = useState(savedWidth)
  useLayoutEffect(() => {
    const element = panel.current
    if (!element || !active) {
      return
    }
    const measure = () => setAvailable(element.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [panel, active])

  const max = Math.min(800, available - 480)
  const width = active && available >= 900 ? Math.min(max, Math.max(minWidth, preferred)) : undefined
  const divider = width && (
    <div className="absolute inset-y-0 z-10" style={{ right: width }}>
      <Splitter
        className="h-full"
        aria-label="Question width"
        orientation="vertical"
        inverted
        value={width}
        defaultValue={defaultWidth}
        min={minWidth}
        max={max}
        onValueChange={(value) => {
          setPreferred(value)
          try {
            localStorage.setItem(storageKey, String(value))
          } catch {}
        }}
      />
    </div>
  )
  return { width, divider }
}
