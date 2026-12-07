import { Button, cn } from '@workerdeck/ui'
import { ExternalLink, UserCog } from 'lucide-react'
import type { WireProfile } from '../../src/bridge-protocol.ts'
import { Empty, Key } from '../ui/Empty.tsx'

export function ProfileList({
  profiles,
  showGateway,
  onOpenDashboard,
}: {
  profiles: readonly WireProfile[]
  showGateway: boolean
  onOpenDashboard: (hostId: string) => void
}) {
  if (profiles.length === 0) {
    return (
      <Empty
        icon={<UserCog />}
        title="No profiles yet"
        description={
          <>
            A profile is one credential set - a Claude config dir, a Codex home. Add one in the dashboard with <Key>link</Key> above.
          </>
        }
      />
    )
  }

  return (
    <div className="flex flex-col gap-1 p-2">
      {profiles.map((profile) => (
        <div
          key={`${profile.hostId}:${profile.name}`}
          className="group flex items-center gap-1.5 rounded px-1.5 py-1 hover:bg-surface-hover"
        >
          <span
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              profile.available === false ? 'bg-danger' : profile.available ? 'bg-success' : 'bg-fg-4',
            )}
          />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-body-sm text-fg-1">{profile.name}</span>
            <span className="truncate text-label text-fg-4">
              {[
                showGateway ? profile.hostName : undefined,
                profile.engine,
                profile.managed ? undefined : 'declared',
                profile.available === false ? (profile.unavailableReason ?? 'unavailable') : undefined,
                profile.accountExpiresAt ? 'account connected' : undefined,
                profile.description ?? profile.configDir,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Open ${profile.name} in the dashboard`}
            onClick={() => onOpenDashboard(profile.hostId)}
          >
            <ExternalLink className="size-3" />
          </Button>
        </div>
      ))}
    </div>
  )
}
