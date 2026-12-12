export type PresenceSurface = {
  readonly session: { conversation?: number } | undefined
  readonly visible: boolean
  pushPresence: (focused: boolean) => void
}

export type PresenceWindow = { focused: boolean; showMine: boolean }

export function presenceFocused(surface: PresenceSurface, focused: PresenceSurface, window: PresenceWindow): boolean {
  return (
    window.showMine &&
    window.focused &&
    surface === focused &&
    surface.visible &&
    surface.session !== undefined &&
    surface.session.conversation === undefined
  )
}

// Falses go out before the true, so a switch never shows one person on two surfaces at once.
export function syncPresence(surfaces: readonly PresenceSurface[], focused: PresenceSurface, window: PresenceWindow): void {
  const states = surfaces.map((surface) => ({ surface, on: presenceFocused(surface, focused, window) }))
  for (const { surface, on } of [...states.filter((s) => !s.on), ...states.filter((s) => s.on)]) {
    surface.pushPresence(on)
  }
}
