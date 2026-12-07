import { useEffect, useState } from 'react'
import type { WireProfile } from '../../src/bridge-protocol.ts'
import type { AppHostMessage, Bridge } from '../bridge.ts'
import { ProfileList } from './ProfileList.tsx'

export function ProfilesApp({ bridge }: { bridge: Bridge }) {
  const [profiles, setProfiles] = useState<readonly WireProfile[]>([])
  const [gateways, setGateways] = useState(0)

  useEffect(
    () =>
      bridge.onHostMessage((msg: AppHostMessage) => {
        if (msg.kind === 'wd-profiles') {
          setProfiles(msg.profiles)
          setGateways(msg.gateways)
        }
      }),
    [bridge],
  )

  return (
    <ProfileList
      profiles={profiles}
      showGateway={gateways > 1}
      onOpenDashboard={(hostId) => bridge.post({ kind: 'wd-open-dashboard', hostId })}
    />
  )
}
