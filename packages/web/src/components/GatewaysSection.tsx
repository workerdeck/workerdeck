import { useState } from 'react'
import { errorMessage, gatewayLabel, parsePairingLink, type MeshLinkState, type MeshPairInfo } from '@workerdeck/protocol'
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  Button,
  CopyButton,
  Input,
  cn,
  toast,
} from '@workerdeck/ui'
import { clientFor, useHosts, type GatewayHost } from '@/lib/hosts.ts'
import { refreshMesh, useMesh, type HostMesh } from '@/hooks/useMesh.ts'

const LINK_LABELS: Record<MeshLinkState, string> = { online: 'Online', connecting: 'Connecting', offline: 'Offline' }

const LINK_DOTS: Record<MeshLinkState, string> = { online: 'bg-success', connecting: 'bg-warning', offline: 'bg-fg-4' }

type Unpairing = { hostId: string; pair: MeshPairInfo; label: string }

export function GatewaysSection() {
  const { hosts } = useHosts()
  const mesh = useMesh()
  const [unpairing, setUnpairing] = useState<Unpairing>()

  const unpair = () => {
    const chosen = unpairing
    setUnpairing(undefined)
    if (!chosen) {
      return
    }
    void clientFor(chosen.hostId)
      ?.unpairGateway(chosen.pair.gatewayId)
      .then(() => toast.success(`Unpaired ${chosen.label}`))
      .catch((e: unknown) => toast.error(errorMessage(e, 'Could not unpair the gateway')))
      .finally(() => void refreshMesh())
  }

  return (
    <>
      {hosts.map((host) => (
        <GatewayBlock
          key={host.id}
          host={host}
          mesh={mesh[host.id]}
          titled={hosts.length > 1}
          onUnpair={(pair, label) => setUnpairing({ hostId: host.id, pair, label })}
        />
      ))}
      <AlertDialog open={unpairing !== undefined} onOpenChange={(next) => !next && setUnpairing(undefined)}>
        <AlertDialogContent>
          <AlertDialogTitle>Unpair {unpairing?.label ?? 'this gateway'}?</AlertDialogTitle>
          <AlertDialogDescription>
            Agents on the two gateways can no longer message or peek at each other. Team links across them stay and show as unavailable
            until the gateways pair again, which needs a new pairing link.
          </AlertDialogDescription>
          <div className="mt-4 flex justify-end gap-2">
            <AlertDialogClose render={<Button variant="outline">Cancel</Button>} />
            <Button variant="destructive" onClick={unpair}>
              Unpair
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function GatewayBlock({
  host,
  mesh,
  titled,
  onUnpair,
}: {
  host: GatewayHost
  mesh: HostMesh | undefined
  titled: boolean
  onUnpair: (pair: MeshPairInfo, label: string) => void
}) {
  const identity = mesh?.identity
  return (
    <div data-slot="gateway-mesh" className="flex flex-col gap-3">
      {titled ? <div className="text-body-sm font-medium text-fg-1">{host.name}</div> : null}
      {identity ? (
        <>
          <NameField key={identity.name} hostId={host.id} name={identity.name} />
          <div className="flex items-center justify-between gap-4">
            <span className="text-body-sm text-fg-2">
              Gateway id
              <span className="block text-label text-fg-4">Permanent. Paired gateways know this one by it.</span>
            </span>
            <span className="flex items-center gap-1">
              <code className="font-mono text-label text-fg-2">{identity.gatewayId}</code>
              <CopyButton value={identity.gatewayId} aria-label="Copy gateway id" />
            </span>
          </div>
          <PairList pairs={mesh.pairs} onUnpair={onUnpair} />
          <PairField hostId={host.id} />
        </>
      ) : (
        <p className="text-label text-fg-4">
          {mesh ? `Paired gateways are not available here${mesh.error ? `: ${mesh.error}` : '.'}` : 'Loading…'}
        </p>
      )}
    </div>
  )
}

function NameField({ hostId, name }: { hostId: string; name: string }) {
  const [value, setValue] = useState(name)
  const [saving, setSaving] = useState(false)
  const next = value.trim()
  const save = () => {
    const client = clientFor(hostId)
    if (!client || !next || next === name) {
      return
    }
    setSaving(true)
    void client
      .renameGateway(next)
      .catch((e: unknown) => toast.error(errorMessage(e, 'Could not rename the gateway')))
      .finally(() => {
        setSaving(false)
        void refreshMesh()
      })
  }
  return (
    <form
      className="flex items-center justify-between gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
    >
      <span className="text-body-sm text-fg-2">
        Gateway name
        <span className="block text-label text-fg-4">What paired gateways and their agents call this one.</span>
      </span>
      <span className="flex items-center gap-2">
        <Input
          aria-label="Gateway name"
          value={value}
          maxLength={64}
          spellCheck={false}
          onChange={(e) => setValue(e.target.value)}
          className="w-40"
        />
        <Button type="submit" variant="outline" disabled={saving || !next || next === name}>
          Rename
        </Button>
      </span>
    </form>
  )
}

function PairList({ pairs, onUnpair }: { pairs: MeshPairInfo[]; onUnpair: (pair: MeshPairInfo, label: string) => void }) {
  if (pairs.length === 0) {
    return <p className="text-label text-fg-4">No paired gateways yet.</p>
  }
  return (
    <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
      {pairs.map((pair) => {
        const label = gatewayLabel(pair.name, pair.gatewayId, pairs)
        return (
          <li key={pair.gatewayId} data-link={pair.link} className="flex items-center gap-2 px-2.5 py-1.5">
            <span aria-hidden className={cn('size-2 shrink-0 rounded-full', LINK_DOTS[pair.link])} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body-sm text-fg-1" title={pair.gatewayId}>
                {label}
              </span>
              <span className="block truncate text-label text-fg-4">
                {[LINK_LABELS[pair.link], pair.url].filter(Boolean).join(' · ')}
              </span>
            </span>
            <Button variant="destructive" size="xs" aria-label={`Unpair ${label}`} onClick={() => onUnpair(pair, label)}>
              Unpair
            </Button>
          </li>
        )
      })}
    </ul>
  )
}

// A password field: the link carries the other gateway's operator key, so it never shows and no manager offers to keep it.
function PairField({ hostId }: { hostId: string }) {
  const [link, setLink] = useState('')
  const [pairing, setPairing] = useState(false)
  const text = link.trim()
  const pair = () => {
    const client = clientFor(hostId)
    if (!client || !text) {
      return
    }
    if (!parsePairingLink(text)) {
      toast.error('That is not a pairing link')
      return
    }
    setPairing(true)
    void client
      .pairGateway(text)
      .then((made) => {
        setLink('')
        toast.success(`Paired with ${made.name}`)
      })
      .catch((e: unknown) => toast.error(errorMessage(e, 'Could not pair the gateway')))
      .finally(() => {
        setPairing(false)
        void refreshMesh()
      })
  }
  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault()
        pair()
      }}
    >
      <div className="flex items-center gap-2">
        <Input
          type="password"
          aria-label="Pairing link"
          placeholder="Pairing link of the other gateway"
          autoComplete="off"
          data-1p-ignore=""
          data-lpignore="true"
          spellCheck={false}
          value={link}
          onChange={(e) => setLink(e.target.value)}
        />
        <Button type="submit" disabled={pairing || !text}>
          Pair gateway
        </Button>
      </div>
      <p className="text-label text-fg-4">Copy the pairing link on the other gateway and paste it here. It is used once and not kept.</p>
    </form>
  )
}
