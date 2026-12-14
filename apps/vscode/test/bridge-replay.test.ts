import { afterEach, describe, expect, it, vi } from 'vitest'
import { Bridge, PANEL_REPLAY_KINDS, type AppHostMessage } from '../webview/bridge.ts'

function stubWebview(): { deliver: (msg: unknown) => void; posted: unknown[] } {
  const handlers: ((e: { data: unknown }) => void)[] = []
  const posted: unknown[] = []
  vi.stubGlobal('window', { addEventListener: (_: string, handler: (e: { data: unknown }) => void) => handlers.push(handler) })
  vi.stubGlobal('acquireVsCodeApi', () => ({
    postMessage: (msg: unknown) => posted.push(msg),
    getState: () => undefined,
    setState: () => {},
  }))
  return { deliver: (msg) => handlers.forEach((handler) => handler({ data: msg })), posted }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('panel bridge replay', () => {
  it('hands a presence focus that arrived before React listened to the late listener', () => {
    const webview = stubWebview()
    const bridge = new Bridge(PANEL_REPLAY_KINDS)
    expect(webview.posted).toEqual([{ kind: 'wd-ready' }])
    webview.deliver({ kind: 'wd-presence', focused: true })
    const seen: AppHostMessage[] = []
    bridge.onHostMessage((msg) => seen.push(msg))
    expect(seen).toEqual([{ kind: 'wd-presence', focused: true }])
  })
})
