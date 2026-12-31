import { useCallback, useEffect, useRef, useState } from 'react'
import { useBookmarks } from '@workerdeck/react'
import type { CatchUpFrom, SessionRow } from '@workerdeck/protocol'
import {
  Button,
  SessionPanel,
  Toaster,
  usePathLinks,
  type PathHit,
  type SessionControls,
  type TerminalAffordances,
  type TerminalMetrics,
} from '@workerdeck/ui'
import type { SurfaceState } from '../src/bridge-protocol.ts'
import type { Bridge } from './bridge.ts'
import { useWidgets } from './widgets.tsx'
import { useGatewayClients } from './gateway-clients.ts'

type Shown = {
  baseUrl: string
  hostId: string
  sessionId: string
  hostName: string
  cwd?: string
  unseen?: CatchUpFrom
  conversation?: number
}

export function App({
  bridge,
  catchUp,
  hideThinking: initialHideThinking,
  terminalMetrics,
  affordances,
  experience,
  fontSize,
}: {
  bridge: Bridge
  catchUp: boolean
  hideThinking: boolean
  terminalMetrics: TerminalMetrics
  affordances: TerminalAffordances | boolean
  experience: boolean
  fontSize?: number
}) {
  const [shown, setShown] = useState<Shown | undefined>(undefined)
  const [held, setHeld] = useState<{ title: string } | undefined>(undefined)
  const [openSubagent, setOpenSubagent] = useState<{ toolUseId: string; nonce: number } | undefined>(undefined)
  const [reveal, setReveal] = useState<{ toolUseId: string; nonce: number } | undefined>(undefined)
  const [openShell, setOpenShell] = useState<{ shellId: string; nonce: number } | undefined>(undefined)
  const [peerRows, setPeerRows] = useState<Record<string, SessionRow>>({})
  const [hideThinking, setHideThinking] = useState(initialHideThinking)
  const [hostFocused, setHostFocused] = useState(false)
  const pageVisible = usePageVisible(experience)
  const controls = useRef<SessionControls | undefined>(undefined)
  // Switching sessions remounts the panel and React flushes the new `onControls` on its own schedule, which can be
  // after a `wd-focus-composer` lands - so the request is recorded and retried rather than fired at whatever is mounted.
  const focusWanted = useRef(false)
  const tryFocus = () => {
    if (!focusWanted.current || !controls.current) {
      return
    }
    focusWanted.current = false
    controls.current.focusComposer()
  }

  useEffect(
    () =>
      bridge.onHostMessage((msg) => {
        if (msg.kind === 'wd-thinking') {
          setHideThinking(msg.hide)
          return
        }
        if (msg.kind === 'wd-presence') {
          setHostFocused(msg.focused)
          return
        }
        if (msg.kind === 'wd-show-session') {
          setShown(msg.session)
          setHeld(msg.held)
          setOpenSubagent(undefined)
          setReveal(undefined)
          setOpenShell(undefined)
          // What an editor tab hands the serializer on window reload; harmless in the bottom panel.
          const session = msg.session
          bridge.setState<SurfaceState | undefined>(
            session
              ? {
                  hostId: session.hostId,
                  sessionId: session.sessionId,
                  cwd: session.cwd,
                  ...(session.conversation === undefined ? {} : { conversation: session.conversation }),
                }
              : undefined,
          )
        } else if (msg.kind === 'wd-open-questions') {
          controls.current?.openQuestions?.()
        } else if (msg.kind === 'wd-set-model') {
          controls.current?.setModel(msg.model)
        } else if (msg.kind === 'wd-set-effort') {
          controls.current?.setEffort(msg.effort)
        } else if (msg.kind === 'wd-set-permission-mode') {
          controls.current?.setPermissionMode(msg.mode)
        } else if (msg.kind === 'wd-insert-composer-text') {
          controls.current?.insertComposerText(msg.text)
        } else if (msg.kind === 'wd-focus-composer') {
          focusWanted.current = true
          tryFocus()
        } else if (msg.kind === 'wd-open-subagent') {
          // Straight to state, unlike the focus above: `openSubagent` is a prop, so a request arriving
          // before the transcript mounted is still read on first render.
          setOpenSubagent({ toolUseId: msg.toolUseId, nonce: msg.nonce })
        } else if (msg.kind === 'wd-reveal-tool-use') {
          setReveal({ toolUseId: msg.toolUseId, nonce: msg.nonce })
        } else if (msg.kind === 'wd-open-shell') {
          setOpenShell({ shellId: msg.shellId, nonce: msg.nonce })
        } else if (msg.kind === 'wd-peer-rows') {
          setPeerRows(msg.rows)
        }
      }),
    [bridge],
  )

  // Focus is sticky across surfaces on the host side, and only a surface can say it was clicked into.
  useEffect(() => {
    const onFocus = () => bridge.post({ kind: 'wd-focus' })
    window.addEventListener('focus', onFocus)
    document.addEventListener('focusin', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('focusin', onFocus)
    }
  }, [bridge])

  const clientFor = useGatewayClients(bridge)
  const client = clientFor(shown?.baseUrl)
  const widgets = useWidgets(bridge, client, shown?.sessionId)

  const page = useRef<HTMLDivElement>(null)
  const openUrl = useCallback(
    (href: string) => {
      if (!/^https?:\/\//i.test(href)) {
        return false
      }
      bridge.post({ kind: 'wd-open-url', url: href })
      return true
    },
    [bridge],
  )
  const openPath = useCallback((hit: PathHit) => bridge.post({ kind: 'wd-open-path', ...hit }), [bridge])
  usePathLinks({ container: page, onOpen: openPath, enabled: shown !== undefined && client !== undefined })

  // Called unconditionally (hooks rule) - the empty key never accumulates entries because toggle
  // is only reachable from a mounted panel.
  const { bookmarks, toggle: toggleBookmark } = useBookmarks(shown ? `${shown.baseUrl}#${shown.sessionId}` : undefined)

  if (held && !shown) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-2 px-5 text-center text-sm text-fg-3">
        <p>
          <span className="font-medium text-fg-2">{held.title}</span> is open as an editor tab.
        </p>
        <p className="text-label text-fg-4">Pick another session in the sidebar to show it here.</p>
        <Button variant="outline" size="sm" className="mt-1" onClick={() => bridge.post({ kind: 'wd-focus-held' })}>
          Focus the tab
        </Button>
      </div>
    )
  }
  if (!shown || !client) {
    return <div className="flex h-screen items-center justify-center text-sm text-fg-3">Pick a session in the WorkerDeck sidebar.</div>
  }

  return (
    // Focusable, or Cmd+C copies an empty string (docs/GOTCHAS.md § VS Code surfaces).
    <div ref={page} tabIndex={-1} className="h-screen outline-none">
      <SessionPanel
        key={`${shown.baseUrl}#${shown.sessionId}#${shown.conversation ?? ''}`}
        client={client}
        sessionId={shown.sessionId}
        conversation={shown.conversation}
        className="h-full"
        terminalMetrics={terminalMetrics}
        affordances={affordances}
        experience={experience}
        widgets={widgets}
        presenceFocused={experience ? hostFocused && pageVisible && shown.conversation === undefined : undefined}
        fontSize={fontSize}
        scrubber
        bookmarks={bookmarks}
        peerRows={peerRows}
        onToggleBookmark={toggleBookmark}
        onOpenFile={(path, line, near) => bridge.post({ kind: 'wd-open-path', path, line, near })}
        onLinkClick={openUrl}
        openSubagent={openSubagent}
        reveal={reveal}
        stickyPrompt
        hideThinking={hideThinking}
        panelSurface="external"
        controlsSurface="external"
        focusComposerOnClick
        unseen={catchUp ? shown.unseen : undefined}
        onGoToCurrent={() => bridge.post({ kind: 'wd-go-to-current', sessionId: shown.sessionId })}
        onOpenSession={(sessionId) => bridge.post({ kind: 'wd-open-session', sessionId })}
        onControls={(c) => {
          controls.current = c
          tryFocus()
        }}
        statusSurface="external"
        onOpenPanel={(panel) => bridge.post({ kind: 'wd-open-panel', panel })}
        onVitals={(vitals) => bridge.post({ kind: 'wd-vitals', vitals })}
        onSubagentChange={(toolUseId) => bridge.post({ kind: 'wd-subagent-open', toolUseId })}
        openShell={openShell}
        onShellChange={(shellId) => bridge.post({ kind: 'wd-shell-open', shellId })}
      />
      <Toaster />
    </div>
  )
}

function usePageVisible(enabled: boolean): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible')
  useEffect(() => {
    if (!enabled) {
      return
    }
    setVisible(document.visibilityState === 'visible')
    const onChange = () => setVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [enabled])
  return visible
}
