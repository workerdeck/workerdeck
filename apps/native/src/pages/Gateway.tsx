import { Clipboard, Scroll, signal, View } from 'nsh'
import { Gateways as Core } from 'wd-core'
import { nav } from '../nav'
import { gateways } from '../store'
import { Button, confirm, Field, Page } from '../ui'

// Adds or edits one gateway: name, address and auth key, or a pairing link that fills both. A link typed into the
// address stays as typed (rewriting a field mid-typing races the keyboard) and is cut to its address on save.
export function Gateway(props: { id: string | null }) {
  const saved = gateways()?.find((g) => g.id === props.id)
  const name = signal(saved?.name === saved?.address ? '' : (saved?.name ?? ''))
  const address = signal(saved?.address ?? '')
  const key = signal('')
  const error = signal<string | null>(null)
  const busy = signal(false)

  const pair = (text: string) => {
    const pairing = Core.parsePairing(text)
    if (!pairing) {
      return false
    }
    address.set(pairing.address)
    key.set(pairing.key)
    error.set(null)
    return true
  }

  const paste = async () => {
    if (!pair(await Clipboard.readText())) {
      error.set('The clipboard holds no pairing link.')
    }
  }

  const save = async () => {
    busy.set(true)
    try {
      const typed = Core.parsePairing(address())?.address ?? address()
      await Core.save(props.id, name(), typed, saved && key() === '' ? null : key())
      nav.pop()
    } catch (e) {
      error.set(e instanceof Error ? e.message : String(e))
    } finally {
      busy.set(false)
    }
  }

  const remove = async () => {
    const sure = await confirm({
      title: `Remove “${saved?.name}”?`,
      description: 'Its auth key is forgotten too.',
      action: 'Remove',
      destructive: true,
    })
    if (!props.id || !sure) {
      return
    }
    await Core.remove(props.id)
    nav.pop()
  }

  return (
    <Page title={saved ? 'Edit gateway' : 'Add gateway'} onBack={() => nav.pop()}>
      <Scroll class="flex-1 bg-background" contentClass="gap-6 p-4 pb-[env(safe-area-inset-bottom)]" keyboardShouldPersistTaps="handled">
        <View class="gap-4">
          <Field
            label="Address"
            value={address()}
            onChange={(value) => {
              address.set(value)
              const pairing = Core.parsePairing(value)
              if (pairing) {
                key.set(pairing.key)
              }
              error.set(null)
            }}
            error={error()}
            help="The gateway's address, or its pairing link."
            placeholder="https://mac.tailnet.ts.net"
            keyboardType="url"
            autoCapitalize="none"
            returnKeyType="next"
          />
          <Field
            label="Auth key"
            value={key()}
            onChange={(value) => key.set(value)}
            help={saved?.keyed ? 'Saved. Leave empty to keep it.' : undefined}
            masked
            autoCapitalize="none"
            returnKeyType="next"
          />
          <Field
            label="Name"
            value={name()}
            onChange={(value) => name.set(value)}
            help="Optional. The address names it otherwise."
            returnKeyType="done"
            onSubmit={save}
          />
          <Button label="Scan pairing code" variant="outline" icon="scan-qr-code" onPress={() => nav.push({ name: 'scan', id: props.id })} />
          <Button label="Paste pairing link" variant="outline" icon="clipboard-paste" onPress={paste} />
        </View>
        <Button label="Save" variant="primary" size="lg" loading={busy()} onPress={save} />
        <If when={saved}>
          <Button label="Remove gateway" variant="danger" icon="trash-2" onPress={remove} />
        </If>
      </Scroll>
    </Page>
  )
}
