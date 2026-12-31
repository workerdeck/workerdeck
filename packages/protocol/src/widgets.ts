export const WIDGET_TOOL = 'widget_show'

export type WidgetMark = { id: string; version: number }

// What a stored widget is, without its files.
export type WidgetInfo = WidgetMark & {
  title: string
  entry: string
  props?: Record<string, unknown>
  state?: unknown
  height?: number
}

export type WidgetSummary = WidgetMark & { title: string; createdAt: number; height?: number }

// Newest first. A call that is still running is found here, before its result names the widget.
export type WidgetsResponse = { widgets: WidgetSummary[] }

// Files are base64 by relative path; absent when only the state was asked for.
export type WidgetResponse = { widget: WidgetInfo; files?: Record<string, string> }

// `built` is said by a window that has compiled the widget without errors but not drawn it.
export type WidgetReport = { version: number; errors: string[]; built?: boolean }

// `version` is the one the state was made in: a late save must not land in what a newer version shows.
export type WidgetPatch = { state?: { version: number; value: unknown }; height?: number; report?: WidgetReport }

export const WIDGET_MAX_HEIGHT = 20_000

const MARK = /\bWidget (w-[0-9a-f]{12}) v(\d+)\b/

export function widgetMarkText({ id, version }: WidgetMark): string {
  return `Widget ${id} v${version}`
}

// How a client finds the widget of a `widget_show` call: engines hand over only the tool's name and its result text.
export function widgetMarkOf(toolName: string, resultText: string | undefined): WidgetMark | undefined {
  if (toolName !== WIDGET_TOOL && !toolName.endsWith(`__${WIDGET_TOOL}`)) {
    return undefined
  }
  const match = MARK.exec(resultText ?? '')
  return match ? { id: match[1]!, version: Number(match[2]) } : undefined
}
