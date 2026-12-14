import { foldActivity, type SessionActivity, type SessionEvent, type SessionInfo } from '@workerdeck/protocol'
import type { SessionHandle } from '@workerdeck/client'

export type LiveSource = Pick<SessionHandle, 'on' | 'everConnected'>

export type LiveSink = { seed?: (session: SessionInfo) => void; event: (event: SessionEvent, live: boolean) => void }

// An event is live when it is past the attach frame's `lastSeq`: everything up to it is replay, on a first attach and
// on a reconnect alike. `attached` is the session a source that already attached handed out before this watch began.
export function watchLive(source: LiveSource, attached: SessionInfo | undefined, sink: LiveSink): () => void {
  let after = Infinity
  const seed = (session: SessionInfo) => {
    after = session.lastSeq
    sink.seed?.(session)
  }
  if (attached && source.everConnected) {
    seed(attached)
  }
  const offAttached = source.on('attached', (frame) => seed(frame.session))
  const offEvent = source.on('event', (event) => sink.event(event, event.seq > after))
  return () => {
    offAttached()
    offEvent()
  }
}

export function watchActivity(
  source: LiveSource,
  attached: SessionInfo | undefined,
  onChange: (activity: SessionActivity | null) => void,
): () => void {
  let current: SessionActivity | undefined
  return watchLive(source, attached, {
    seed: (session) => {
      current = session.activity
      onChange(current ?? null)
    },
    event: (event, live) => {
      if (!live) {
        return
      }
      const next = foldActivity(current, event)
      if (next !== current) {
        current = next
        onChange(next ?? null)
      }
    },
  })
}

export function watchFreshAllows(
  source: LiveSource,
  attached: SessionInfo | undefined,
  toolUseOf: (requestId: string) => string | undefined,
  onFresh: (toolUseId: string) => void,
): () => void {
  const asked = new Map<string, string>()
  return watchLive(source, attached, {
    event: (event, live) => {
      if (event.type === 'permission_requested') {
        asked.set(event.request.id, event.request.toolUseId)
        return
      }
      if (event.type !== 'permission_resolved') {
        return
      }
      const toolUseId = asked.get(event.requestId) ?? toolUseOf(event.requestId)
      asked.delete(event.requestId)
      if (live && event.behavior === 'allow' && event.author && toolUseId !== undefined) {
        onFresh(toolUseId)
      }
    },
  })
}
