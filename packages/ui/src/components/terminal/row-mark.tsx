import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { liveThoughtIds, type TranscriptState } from '@workerdeck/react'
import { useMotionClock } from '../agent/motion-clock.ts'
import { usePrefersReducedMotion } from '../agent/pulse.tsx'
import type { TodoStatus } from './todos.ts'

export type RowMarkName =
  | 'prompt'
  | 'brief'
  | 'thinking'
  | 'thinking-live'
  | 'text'
  | 'tool-waiting'
  | 'tool-running'
  | 'tool-done'
  | 'tool-failed'
  | 'result'
  | 'shell'
  | 'peer-in'
  | 'peer-out'
  | 'notice'
  | 'fold'
  | 'fold-pending'
  | 'file'
  | 'todo-pending'
  | 'todo-in_progress'
  | 'todo-completed'

export type ToolMarkState = { busy: boolean; failed: boolean; waiting?: boolean }

const DIAMOND = 'M6 1.6 10.4 6 6 10.4 1.6 6Z'
const TRIANGLE = 'M6 2 10.5 9.75h-9Z'
const TODO_BOX = { x: 2.25, y: 2.25, width: 7.5, height: 7.5, rx: 1.5, strokeWidth: 1.25 }

const RAYS = 'M6 1.5v9M2.1 3.75l7.8 4.5M9.9 3.75l-7.8 4.5'

const ART: Record<RowMarkName, ReactNode> = {
  prompt: <path d="M4.25 2.5 7.75 6 4.25 9.5" strokeWidth={1.75} />,
  brief: <path d="M4.25 2.5 7.75 6 4.25 9.5" />,
  thinking: <path d={RAYS} strokeWidth={1.25} />,
  'thinking-live': <path className="term-rowmark-breath" d={RAYS} strokeWidth={1.25} />,
  text: <circle cx={6} cy={6} r={3.25} fill="currentColor" stroke="none" />,
  'tool-waiting': <path d={DIAMOND} />,
  'tool-running': (
    <>
      <path d={DIAMOND} opacity={0.3} />
      <path className="term-rowmark-run" d={DIAMOND} pathLength={100} strokeDasharray="30 70" />
    </>
  ),
  'tool-done': <path d={DIAMOND} fill="currentColor" strokeWidth={1} />,
  'tool-failed': <path d="M3 3l6 6M9 3 3 9" strokeWidth={1.75} />,
  result: <path d="M2.75 1v4.25a2 2 0 0 0 2 2H10.5" strokeWidth={1.25} />,
  shell: <path d="M2 3.25 5 6 2 8.75M6.5 9.25h3.75" />,
  'peer-in': <path d="M1.75 2.5v7M4.5 6h6M8 3.5 10.5 6 8 8.5" />,
  'peer-out': <path d="M10.25 2.5v7M7.5 6h-6M4 3.5 1.5 6 4 8.5" />,
  notice: <path d={TRIANGLE} fill="currentColor" />,
  fold: <path d="M3 2.25 6 4.75 9 2.25M3 9.75 6 7.25 9 9.75" strokeWidth={1.25} />,
  'fold-pending': <path className="term-rowmark-breath" d="M3 2.25 6 4.75 9 2.25M3 9.75 6 7.25 9 9.75" strokeWidth={1.25} />,
  file: <path d="M6 1.5v6M3.5 5.25 6 7.75 8.5 5.25M2.5 10.25h7" />,
  'todo-pending': <rect {...TODO_BOX} />,
  'todo-in_progress': (
    <>
      <rect {...TODO_BOX} />
      <path d="M2.25 3.75a1.5 1.5 0 0 1 1.5-1.5H6v7.5H3.75a1.5 1.5 0 0 1-1.5-1.5Z" fill="currentColor" stroke="none" />
    </>
  ),
  'todo-completed': (
    <>
      <rect {...TODO_BOX} />
      <path d="M4.25 6.1 5.5 7.4 7.9 4.7" strokeWidth={1.25} />
    </>
  ),
}

const MOVING: ReadonlySet<RowMarkName> = new Set(['thinking-live', 'tool-running', 'fold-pending'])

const NO_THOUGHTS: ReadonlySet<string> = new Set()

const DrawnMarksContext = createContext(false)

const LiveThoughtsContext = createContext(NO_THOUGHTS)

export const DrawnMarksProvider = DrawnMarksContext.Provider

export function useDrawnMarks(): boolean {
  return useContext(DrawnMarksContext)
}

export function LiveThoughtsProvider({ state, children }: { state: Pick<TranscriptState, 'status' | 'items'>; children: ReactNode }) {
  const key = useDrawnMarks() ? liveThoughtIds(state).join('\n') : ''
  const ids = useMemo(() => (key ? new Set(key.split('\n')) : NO_THOUGHTS), [key])
  return <LiveThoughtsContext.Provider value={ids}>{children}</LiveThoughtsContext.Provider>
}

export function useLiveThought(id: string): boolean {
  return useContext(LiveThoughtsContext).has(id)
}

export function toolMarkName({ busy, failed, waiting }: ToolMarkState): RowMarkName {
  if (failed) {
    return 'tool-failed'
  }
  if (busy) {
    return waiting ? 'tool-waiting' : 'tool-running'
  }
  return 'tool-done'
}

export function todoMarkName(status: TodoStatus): RowMarkName {
  return `todo-${status}`
}

function Clocked() {
  useMotionClock(!usePrefersReducedMotion())
  return null
}

export function DrawnMark({ name }: { name: RowMarkName }) {
  return (
    <svg className="term-rowmark" data-mark={name} viewBox="0 0 12 12" aria-hidden>
      {ART[name]}
      {MOVING.has(name) ? <Clocked /> : null}
    </svg>
  )
}

// The children are the classic glyph, drawn untouched wherever the host has not asked for drawn marks.
export function RowMark({ name, children }: { name: RowMarkName; children: ReactNode }) {
  return useDrawnMarks() ? <DrawnMark name={name} /> : children
}
