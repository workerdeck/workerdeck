import { useCallback, useEffect, useRef, useState } from 'react'
import type { SessionHandle } from '@workerdeck/client'
import {
  PRESENCE_RENEW_MS,
  TYPING_INTERVAL_MS,
  TYPING_LENGTH_MAX,
  type ReactionChange,
  type Reaction,
  type Person,
  type PresenceFrame,
  type TypingSample,
} from '@workerdeck/protocol'

export type UsePresenceResult = {
  pictureVersion?: number
  selfKey?: string
  reactions: Reaction[]
  setReaction?: (change: ReactionChange) => Promise<void>
  viewers: Person[]
  typing: TypingSample[]
  draftChanged: (length: number) => void
}

type Snapshot = { reactions?: Reaction[]; canReact?: boolean; handle: SessionHandle; selfKey?: string; frame?: PresenceFrame }

export function usePresence(handle: SessionHandle | undefined, focused: boolean | undefined): UsePresenceResult {
  const [state, setState] = useState<Snapshot>()
  const edit = useRef<((length: number) => void) | undefined>(undefined)
  const draftChanged = useCallback((length: number) => edit.current?.(length), [])
  const participating = focused === undefined ? undefined : handle

  useEffect(() => {
    if (!participating) {
      setState(undefined)
      return
    }
    const readReactions = () => ({ canReact: participating.canReact, reactions: participating.reactions?.items })
    const offReactions = participating.on('reactions', () => {
      const updates = readReactions()
      setState((previous) => (previous?.handle === participating ? { ...previous, ...updates } : previous))
    })
    let expiry: ReturnType<typeof setTimeout> | undefined
    const display = (frame?: PresenceFrame) => {
      clearTimeout(expiry)
      const received = performance.now()
      const update = () => {
        const elapsed = performance.now() - received
        const typing = frame?.typing.filter((item) => item.ttlMs > elapsed) ?? []
        setState({ ...readReactions(), handle: participating, selfKey: participating.presenceKey, frame: frame && { ...frame, typing } })
        if (typing.length) {
          expiry = setTimeout(update, Math.ceil(Math.min(...typing.map((item) => item.ttlMs)) - elapsed))
        }
      }
      update()
    }
    const offEnded = participating.on('presenceEnded', () => display())
    const offFrame = participating.on('presence', display)
    const offAttach = participating.on('attached', () => display())
    const offConnection = participating.on('connectionChange', () => display())
    display(participating.presence)
    return () => {
      offReactions()
      offEnded()
      offFrame()
      offAttach()
      offConnection()
      clearTimeout(expiry)
    }
  }, [participating])

  const snapshot = state?.handle === participating ? state : undefined
  const selfKey = snapshot?.selfKey
  useEffect(() => {
    if (!participating || !selfKey || focused === undefined) {
      return
    }
    participating.setViewing(focused)
    if (!focused) {
      return
    }
    const renew = setInterval(() => participating.setViewing(true), PRESENCE_RENEW_MS)
    let next = 0
    let trailing: ReturnType<typeof setTimeout> | undefined
    const clear = () => {
      clearTimeout(trailing)
      participating.typing(0)
    }
    const offSend = participating.on('promptSent', clear)
    edit.current = (length) => {
      if (!Number.isInteger(length) || length < 0) {
        return
      }
      if (!length) {
        clear()
        return
      }
      const publish = () => {
        participating.typing(Math.min(length, TYPING_LENGTH_MAX))
        next = performance.now() + TYPING_INTERVAL_MS
      }
      clearTimeout(trailing)
      const wait = next - performance.now()
      if (wait > 0) {
        trailing = setTimeout(publish, Math.ceil(wait))
      } else {
        publish()
      }
    }
    return () => {
      edit.current = undefined
      offSend()
      clearTimeout(trailing)
      clearInterval(renew)
      participating.setViewing(false)
    }
  }, [participating, selfKey, focused])
  const setReaction = useCallback((change: ReactionChange) => participating!.setReaction(change), [participating])
  return {
    pictureVersion: snapshot?.frame?.pictureVersion,
    selfKey,
    reactions: snapshot?.reactions ?? [],
    setReaction: snapshot?.canReact ? setReaction : undefined,
    viewers: snapshot?.frame?.viewers ?? [],
    typing: snapshot?.frame?.typing ?? [],
    draftChanged,
  }
}
