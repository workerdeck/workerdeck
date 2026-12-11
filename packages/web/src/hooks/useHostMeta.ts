import { useEffect, useState } from 'react'
import type { GatewayMeta } from '@workerdeck/protocol'
import { clientFor, useHosts } from '../lib/hosts.ts'

const REFRESH_MS = 60_000

export type HostMeta = {
  keepAwake: Readonly<Record<string, boolean | 'always' | undefined>>
}

// The operator-only half of each gateway's `/meta`.
export function useHostMeta(): HostMeta {
  const { hosts } = useHosts()
  const [meta, setMeta] = useState<HostMeta>({ keepAwake: {} })
  const ids = hosts.map((host) => host.id).join('\0')
  useEffect(() => {
    let live = true
    const load = async () => {
      const entries = await Promise.all(
        ids
          .split('\0')
          .filter(Boolean)
          .map(
            async (id) =>
              [
                id,
                await clientFor(id)
                  ?.meta()
                  .catch((): GatewayMeta | undefined => undefined),
              ] as const,
          ),
      )
      if (live) {
        setMeta({
          keepAwake: Object.fromEntries(entries.map(([id, answer]) => [id, answer?.alwaysAwake ? 'always' : answer?.keepAwake])),
        })
      }
    }
    void load()
    const timer = setInterval(() => void load(), REFRESH_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [ids])
  return meta
}
