import { describe, expect, it } from 'vitest'
import { presenceFocused, syncPresence, type PresenceSurface, type PresenceWindow } from '../src/presence-focus.ts'

type FakeSurface = PresenceSurface & { session: { conversation?: number } | undefined; visible: boolean; pushed: boolean[] }

function surface(over: Partial<Pick<FakeSurface, 'session' | 'visible'>> = {}): FakeSurface {
  const fake: FakeSurface = {
    session: 'session' in over ? over.session : {},
    visible: over.visible ?? true,
    pushed: [],
    pushPresence: (focused) => fake.pushed.push(focused),
  }
  return fake
}

const ON: PresenceWindow = { focused: true, showMine: true }

describe('presenceFocused', () => {
  it('is true only for the focused, visible, live surface in a focused window with presence shown', () => {
    const live = surface()
    expect(presenceFocused(live, live, ON)).toBe(true)
    expect(presenceFocused(live, surface(), ON)).toBe(false)
    expect(presenceFocused(live, live, { focused: false, showMine: true })).toBe(false)
    expect(presenceFocused(live, live, { focused: true, showMine: false })).toBe(false)
  })

  it('never counts a hidden tab, an empty or held panel, or a past conversation', () => {
    const hidden = surface({ visible: false })
    const held = surface({ session: undefined })
    const past = surface({ session: { conversation: 2 } })
    expect(presenceFocused(hidden, hidden, ON)).toBe(false)
    expect(presenceFocused(held, held, ON)).toBe(false)
    expect(presenceFocused(past, past, ON)).toBe(false)
  })
})

describe('syncPresence', () => {
  it('pushes false to the previous surface before true to the new one', () => {
    const order: string[] = []
    const panel = surface()
    const tab = surface()
    panel.pushPresence = (on) => order.push(`panel:${on}`)
    tab.pushPresence = (on) => order.push(`tab:${on}`)
    syncPresence([tab, panel], panel, ON)
    expect(order).toEqual(['tab:false', 'panel:true'])
    order.length = 0
    syncPresence([panel, tab], tab, ON)
    expect(order).toEqual(['panel:false', 'tab:true'])
  })

  it('turns every surface off when the window blurs or presence is hidden', () => {
    const panel = surface()
    const tab = surface()
    syncPresence([panel, tab], tab, { focused: false, showMine: true })
    syncPresence([panel, tab], tab, { focused: true, showMine: false })
    expect(panel.pushed).toEqual([false, false])
    expect(tab.pushed).toEqual([false, false])
  })
})
