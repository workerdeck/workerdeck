import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import type { WorkerDeckClient } from '@workerdeck/client'
import type { WidgetCall, WidgetHost } from '@workerdeck/ui'
import type { WidgetFrameMessage, WidgetPageMessage, WidgetTheme } from '../src/bridge-protocol.ts'
import type { Bridge } from './bridge.ts'
import { WidgetSlots } from './widget-slots.ts'
import { WidgetStore } from './widget-store.ts'

const DEFAULT_HEIGHT = 240
const MAX_OF_VIEW = 0.8
const MIN_CAP = 160
const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock'

const slots = new WidgetSlots()
let nextFrame = 1

function currentTheme(): WidgetTheme {
  const root = document.documentElement
  return { style: root.style.cssText, bodyClass: document.body.className, theme: root.dataset.theme ?? 'dark' }
}

function capOf(element: Element | null): number {
  const view = element?.closest('[data-slot="conversation"]')?.clientHeight ?? window.innerHeight
  return Math.max(MIN_CAP, Math.floor(view * MAX_OF_VIEW))
}

export function useWidgets(bridge: Bridge, client: WorkerDeckClient | undefined, sessionId: string | undefined): WidgetHost | undefined {
  return useMemo(() => {
    if (!client || sessionId === undefined) {
      return undefined
    }
    const store = new WidgetStore(client, sessionId, (widgetId) => bridge.post({ kind: 'wd-widget-check', widgetId }))
    return {
      render: (call) => <Widget store={store} bridge={bridge} call={call} />,
      height: (call) =>
        Math.min(
          store.heightOf(call) ?? call.height ?? DEFAULT_HEIGHT,
          capOf(document.querySelector('[data-slot="conversation-content"]')),
        ),
      onCalls: store.setCalls,
    }
  }, [bridge, client, sessionId])
}

function Widget({ store, bridge, call }: { store: WidgetStore; bridge: Bridge; call: WidgetCall }) {
  useSyncExternalStore(store.subscribe, store.revision)
  const box = useRef<HTMLDivElement>(null)
  const place = store.placeOf(call)
  const [live, setLive] = useState(false)
  const [cap, setCap] = useState(() => capOf(document.querySelector('[data-slot="conversation-content"]')))
  const [reported, setReported] = useState<number | undefined>(undefined)
  const [scrolling, setScrolling] = useState({ active: false, more: false })
  const [error, setError] = useState<{ version: number; text: string } | undefined>(undefined)
  const wanted = reported ?? store.heightOf(call) ?? call.height ?? DEFAULT_HEIGHT

  useEffect(() => slots.add(box.current!, setLive), [])

  useEffect(() => {
    const view = box.current?.closest('[data-slot="conversation"]')
    if (!view) {
      return
    }
    const observer = new ResizeObserver(() => setCap(capOf(view)))
    observer.observe(view)
    return () => observer.disconnect()
  }, [])

  const failed = error !== undefined && error.version === place?.version ? error.text : undefined
  return (
    <div
      ref={box}
      data-slot="widget"
      className="relative mr-2 overflow-hidden"
      style={{ height: failed === undefined ? Math.min(wanted, cap) : undefined }}
    >
      {live && place && failed === undefined ? (
        <WidgetFrame
          key={place.version}
          bridge={bridge}
          widgetId={place.id}
          title={call.title}
          scroll={wanted > cap}
          onHeight={(height) => {
            store.setHeight(place.id, height)
            setReported(height)
          }}
          onScroll={setScrolling}
          onError={(text) => setError({ version: place.version, text })}
        />
      ) : (
        <span className={failed === undefined ? 'text-fg-4' : 'text-danger'}>{failed ?? call.title}</span>
      )}
      {live && failed === undefined && scrolling.more && !scrolling.active && <MoreBelow />}
    </div>
  )
}

function MoreBelow() {
  return (
    <div
      data-slot="widget-more"
      className="pointer-events-none absolute inset-x-0 bottom-0 flex h-12 items-end justify-end bg-gradient-to-t from-bg to-transparent"
    >
      <span className="mr-1 rounded border border-border bg-surface px-2 text-fg-3 text-label">Click to scroll</span>
    </div>
  )
}

type WidgetFrameProps = {
  bridge: Bridge
  widgetId: string
  title: string
  scroll: boolean
  onHeight: (height: number) => void
  onScroll: (at: { active: boolean; more: boolean }) => void
  onError: (text: string) => void
}

function WidgetFrame({ bridge, widgetId, title, scroll, onHeight, onScroll, onError }: WidgetFrameProps) {
  const iframe = useRef<HTMLIFrameElement>(null)
  const [url, setUrl] = useState<string | undefined>(undefined)
  const latest = useRef({ onHeight, onScroll, onError })
  latest.current = { onHeight, onScroll, onError }

  useEffect(() => {
    const frame = nextFrame++
    let origin: string | undefined
    const send = (message: WidgetFrameMessage) => {
      if (origin !== undefined) {
        iframe.current?.contentWindow?.postMessage(message, origin)
      }
    }
    const offHost = bridge.onHostMessage((msg) => {
      if (msg.kind === 'wd-widget-page' && msg.frame === frame) {
        origin = new URL(msg.url).origin
        setUrl(msg.url)
      } else if (msg.kind === 'wd-widget-failed' && msg.frame === frame) {
        latest.current.onError(msg.error)
      } else if (msg.kind === 'wd-widget-out' && msg.frame === frame) {
        send(msg.message)
      }
    })
    const onMessage = (event: MessageEvent<{ widget?: WidgetPageMessage } | undefined>) => {
      const message = event.data?.widget
      // The origin too: a page that navigated away keeps its window.
      if (!message || event.origin !== origin || event.source === null || event.source !== iframe.current?.contentWindow) {
        return
      }
      switch (message.kind) {
        case 'wd-frame-height': {
          if (message.height > 0) {
            latest.current.onHeight(message.height)
            bridge.post({ kind: 'wd-widget-height', frame, height: message.height })
          }
          return
        }
        case 'wd-frame-scroll': {
          latest.current.onScroll({ active: message.active, more: message.more })
          return
        }
        case 'wd-frame-focus': {
          bridge.post({ kind: 'wd-focus' })
          return
        }
        case 'wd-frame-key': {
          window.dispatchEvent(new KeyboardEvent('keydown', { ...message.init, bubbles: true, cancelable: true }))
          return
        }
        default: {
          bridge.post({ kind: 'wd-widget-in', frame, message })
        }
      }
    }
    window.addEventListener('message', onMessage)
    const stopTheme = onThemeChange(() => send({ kind: 'wd-frame-theme', theme: currentTheme() }))
    bridge.post({ kind: 'wd-widget-open', frame, widgetId, theme: currentTheme() })
    return () => {
      offHost()
      stopTheme()
      window.removeEventListener('message', onMessage)
      bridge.post({ kind: 'wd-widget-close', frame })
    }
  }, [bridge, widgetId])

  useFit(iframe, url, scroll)

  return url === undefined ? (
    <span className="text-fg-4">{title}</span>
  ) : (
    <iframe
      ref={iframe}
      src={url}
      title={title}
      sandbox={SANDBOX}
      allow="clipboard-write; fullscreen"
      className="block h-full w-full border-0"
    />
  )
}

// Without this a page one line too high shows a scroll bar for the moment until its row has grown.
function useFit(iframe: RefObject<HTMLIFrameElement | null>, url: string | undefined, scroll: boolean): void {
  useEffect(() => {
    const element = iframe.current
    if (!element || url === undefined) {
      return
    }
    const send = () => {
      const message: WidgetFrameMessage = { kind: 'wd-frame-fit', scroll }
      element.contentWindow?.postMessage(message, new URL(url).origin)
    }
    send()
    element.addEventListener('load', send)
    return () => element.removeEventListener('load', send)
  }, [iframe, url, scroll])
}

function onThemeChange(run: () => void): () => void {
  const observer = new MutationObserver(run)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-theme'] })
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] })
  return () => observer.disconnect()
}
