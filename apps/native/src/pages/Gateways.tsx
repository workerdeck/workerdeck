import { Scroll, View } from 'nsh'
import { platform } from 'os'
import { nav } from '../nav'
import { gateways } from '../store'
import { Button, Empty, IconButton, Icon, ListRow, Page, Separator } from '../ui'

function add() {
  nav.push({ name: 'gateway', id: null })
}

// The saved gateways: a row opens its editor, the + adds one.
export function Gateways() {
  return (
    <Page
      title="Gateways"
      onBack={() => nav.pop()}
      items={platform() === 'ios' ? [{ key: 'add', symbol: 'plus', label: 'Add gateway', onPress: add }] : undefined}
      actions={platform() === 'ios' ? undefined : <IconButton icon="plus" label="Add gateway" onPress={add} />}
    >
      <If
        when={gateways()?.length !== 0}
        else={
          <Empty
            icon="server"
            title="No gateways"
            description="Add a gateway to see its agents."
            action={<Button label="Add gateway" variant="primary" icon="plus" onPress={add} />}
          />
        }
      >
        <Scroll class="flex-1 bg-background" contentClass="p-4 pb-[env(safe-area-inset-bottom)]">
          <View class="overflow-hidden rounded-(--radius-lg) border border-border">
            <Each of={gateways() ?? []} key={(g) => g.id}>
              {(gateway, index) => (
                <>
                  <If when={index() > 0}>
                    <Separator inset />
                  </If>
                  <ListRow
                    title={gateway().name}
                    subtitle={gateway().address}
                    leading={<Icon name="server" size="md" tone="muted-foreground" />}
                    chevron
                    onPress={() => nav.push({ name: 'gateway', id: gateway().id })}
                  />
                </>
              )}
            </Each>
          </View>
        </Scroll>
      </If>
    </Page>
  )
}
