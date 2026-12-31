import type { ReactNode } from 'react'
import { WIDGET_TOOL, widgetMarkOf } from '@workerdeck/protocol'
import type { TranscriptItem } from '@workerdeck/react'

// One `widget_show` call. `id` is missing while the first call of a widget runs: only its result names it.
export type WidgetCall = { callId: string; title: string; running: boolean; ts?: number; id?: string; version?: number; height?: number }

// How a host draws widgets in their rows. Without one a call is an ordinary tool row.
export type WidgetHost = {
  render: (call: WidgetCall) => ReactNode
  // The height of a widget that is not mounted, so that the row keeps its place.
  height: (call: WidgetCall) => number | undefined
  // Every widget call there is, on each change; none once the transcript is gone.
  onCalls?: (calls: readonly WidgetCall[]) => void
}

export type WidgetRows = { calls: WidgetCall[]; drawn: Map<string, WidgetCall> }

const NO_WIDGETS: WidgetRows = { calls: [], drawn: new Map() }

function isWidgetCall(name: string): boolean {
  return name === WIDGET_TOOL || name.endsWith(`__${WIDGET_TOOL}`)
}

// The first call of a widget draws it; a later one with its id updates it there and stays a plain row.
export function widgetRows(items: readonly TranscriptItem[]): WidgetRows {
  const calls: WidgetCall[] = []
  const drawn = new Map<string, WidgetCall>()
  const seen = new Set<string>()
  for (const item of items) {
    if (item.kind !== 'tool_call' || !isWidgetCall(item.name) || item.result?.isError) {
      continue
    }
    const mark = widgetMarkOf(item.name, item.result?.text)
    if (item.result && !mark) {
      continue
    }
    const input = (item.input ?? {}) as { title?: unknown; id?: unknown; height?: unknown }
    const id = mark?.id ?? (typeof input.id === 'string' ? input.id : undefined)
    const call: WidgetCall = {
      callId: item.id,
      title: typeof input.title === 'string' ? input.title : '',
      running: !item.result,
      ts: item.ts,
      id,
      version: mark?.version,
      height: typeof input.height === 'number' ? input.height : undefined,
    }
    calls.push(call)
    if (id === undefined || !seen.has(id)) {
      drawn.set(item.id, call)
    }
    if (id !== undefined) {
      seen.add(id)
    }
  }
  return calls.length === 0 ? NO_WIDGETS : { calls, drawn }
}
