import { sendMessage, type SessionTarget } from './panel.ts'

export * from './panel.ts'
export { getPanelState as getWidgetState, setPanelState as setWidgetState, usePanelState as useWidgetState } from './panel.ts'

function session(): SessionTarget {
  const own = window.workerdeck.session as SessionTarget | undefined
  if (!own) {
    throw new Error('This page is not a widget in a chat.')
  }
  return own
}

export function getWidgetProps<T>(): T {
  return (window.workerdeck.props ?? {}) as T
}

// New props arrive with a new page, so they never change under a mounted one.
export function useWidgetProps<T>(): T {
  return getWidgetProps<T>()
}

// A message from the person to the agent that drew the widget.
export async function reply(text: string): Promise<void> {
  await sendMessage(session(), text)
}
