import { gatewayLabel, type MeshLinkState, type MeshPairsResponse } from '@workerdeck/protocol'
import { Button, cn } from '@workerdeck/ui'
import { Pencil, Plug, Settings, Trash2, Unlink } from 'lucide-react'
import type { WireHost } from '../../src/bridge-protocol.ts'
import { Empty, Key } from '../ui/Empty.tsx'

const PROBE_LABELS: Record<WireHost['probe'], string> = {
  connected: 'connected',
  pending: 'checking…',
  unauthorized: 'unauthorized',
  unreachable: 'unreachable',
}

const LINK_DOTS: Record<MeshLinkState, string> = { online: 'bg-success', connecting: 'bg-fg-4', offline: 'bg-danger' }

export function GatewayList({
  hosts,
  sessionCounts,
  mesh,
  onEdit,
  onRemove,
  onUnpair,
}: {
  hosts: readonly WireHost[]
  sessionCounts: Record<string, number>
  mesh: Record<string, MeshPairsResponse>
  onEdit: (hostId: string) => void
  onRemove: (hostId: string) => void
  onUnpair: (hostId: string, gatewayId: string) => void
}) {
  if (hosts.length === 0) {
    return (
      <Empty
        icon={<Plug />}
        title="No gateways yet"
        description={
          <>
            Turn on <code className="font-mono">workerdeck.host.enabled</code> to run one here, start one with{' '}
            <code className="font-mono">npx workerdeck</code>, or add a remote one with <Key>+</Key> above.
          </>
        }
      />
    )
  }

  return (
    <div className="flex flex-col gap-1 p-2">
      {hosts.map((host) => (
        <div key={host.id} className="flex flex-col">
          <div
            className="group flex items-center gap-1.5 rounded px-1.5 py-1 hover:bg-surface-hover"
            data-vscode-context={JSON.stringify({
              webviewSection: 'gateway',
              hostId: host.id,
              ...(mesh[host.id] ? { wd_mesh: true } : {}),
              preventDefaultContextMenuItems: true,
            })}
          >
            <span
              className={cn(
                'size-1.5 shrink-0 rounded-full',
                host.probe === 'connected' ? 'bg-success' : host.probe === 'pending' ? 'bg-fg-4' : 'bg-danger',
              )}
            />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-body-sm text-fg-1">{host.name}</span>
              <span className="truncate text-label text-fg-4">
                {host.managed ? 'Host Mode · ' : ''}
                {mesh[host.id] && mesh[host.id]!.name !== host.name ? `as ${mesh[host.id]!.name} · ` : ''}
                {host.rawUrl} · {PROBE_LABELS[host.probe]}
                {host.probe === 'connected' ? ` · ${sessionCounts[host.id] ?? 0} session${sessionCounts[host.id] === 1 ? '' : 's'}` : ''}
              </span>
            </span>
            {host.managed ? (
              <Button variant="ghost" size="icon-sm" aria-label={`Host Mode settings for ${host.name}`} onClick={() => onEdit(host.id)}>
                <Settings className="size-3" />
              </Button>
            ) : (
              <>
                <Button variant="ghost" size="icon-sm" aria-label={`Edit ${host.name}`} onClick={() => onEdit(host.id)}>
                  <Pencil className="size-3" />
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label={`Remove ${host.name}`} onClick={() => onRemove(host.id)}>
                  <Trash2 className="size-3" />
                </Button>
              </>
            )}
          </div>
          {(mesh[host.id]?.pairs ?? []).map((pair) => (
            <div
              key={pair.gatewayId}
              className="group flex items-center gap-1.5 rounded py-0.5 pr-1.5 pl-5 hover:bg-surface-hover"
              data-vscode-context={JSON.stringify({
                webviewSection: 'pair',
                hostId: host.id,
                gatewayId: pair.gatewayId,
                preventDefaultContextMenuItems: true,
              })}
            >
              <span className={cn('size-1.5 shrink-0 rounded-full', LINK_DOTS[pair.link])} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-body-sm text-fg-2">{gatewayLabel(pair.name, pair.gatewayId, mesh[host.id]!.pairs)}</span>
                <span className="truncate text-label text-fg-4">
                  paired · {pair.link}
                  {pair.url ? ` · ${pair.url}` : ''}
                </span>
              </span>
              <Button variant="ghost" size="icon-sm" aria-label={`Unpair ${pair.name}`} onClick={() => onUnpair(host.id, pair.gatewayId)}>
                <Unlink className="size-3" />
              </Button>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
