import { nativeComponent, signal, Text, View } from 'nsh'
import { Gateways as Core } from 'wd-core'
import { nav } from '../nav'
import { gateways } from '../store'
import { Empty, Page } from '../ui'

type Failure = 'denied' | 'unavailable'

const Scanner = nativeComponent<{}, { scan: { text: string }; fail: { reason: Failure } }>('wd.scanner', { props: [], events: ['scan', 'fail'] })

const HINT = 'Point the camera at the QR code from `workerdeck pair-link` or the VS Code remote access page.'

// Reads a pairing QR code and saves the gateway it names (`id`: the one being edited keeps its name), then returns
// past the editor that opened it.
export function Scan(props: { id: string | null }) {
  const failure = signal<Failure | null>(null)
  const problem = signal<string | null>(null)
  let saving = false

  const scanned = async (text: string) => {
    const pairing = Core.parsePairing(text)
    if (!pairing) {
      problem.set('That QR code is not a WorkerDeck pairing link.')
      return
    }
    if (saving) {
      return
    }
    saving = true
    try {
      const saved = gateways()?.find((g) => g.id === props.id)
      const name = saved && saved.name !== saved.address ? saved.name : ''
      await Core.save(props.id, name, pairing.address, pairing.key)
      nav.pop(2)
    } catch (e) {
      problem.set(e instanceof Error ? e.message : String(e))
      saving = false
    }
  }

  return (
    <Page title="Scan pairing code" onBack={() => nav.pop()}>
      <If
        when={failure()}
        else={
          <View class="flex-1 bg-background">
            <Scanner class="flex-1" onScan={(data) => void scanned(data.text)} onFail={(data) => failure.set(data.reason)} />
            <View class="gap-1 p-4 pb-[env(safe-area-inset-bottom)]">
              <Text class={problem() ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>{problem() ?? HINT}</Text>
            </View>
          </View>
        }
      >
        {(reason) => (
          <Empty
            icon="camera-off"
            title={reason() === 'denied' ? 'Camera access is off' : 'No camera'}
            description={reason() === 'denied' ? 'Allow WorkerDeck to use the camera in Settings, or paste the pairing link instead.' : 'Paste the pairing link instead.'}
          />
        )}
      </If>
    </Page>
  )
}
