import { useCallback, useRef } from 'react'
import { WorkerDeckClient } from '@workerdeck/client'
import type { Bridge } from './bridge.ts'

// One client per gateway URL for the webview's lifetime, so a re-render or a fresh host list never resets a client's state.
export function useGatewayClients(bridge: Bridge): (baseUrl: string | undefined) => WorkerDeckClient | undefined {
  const clients = useRef(new Map<string, WorkerDeckClient>())
  return useCallback(
    (baseUrl) => {
      if (!baseUrl) {
        return undefined
      }
      const held =
        clients.current.get(baseUrl) ?? new WorkerDeckClient({ baseUrl, fetchImpl: bridge.fetch, WebSocketImpl: bridge.WebSocketImpl })
      clients.current.set(baseUrl, held)
      return held
    },
    [bridge],
  )
}
