import { List, signal, Text, View } from 'nsh'
import { Sessions as Core, type SessionCard } from 'wd-core'
import { nav } from '../nav'
import { gateways, sessions } from '../store'
import { Badge, Banner, Button, Empty, Icon, IconButton, ListRow, Menu, MenuItem, Page, SectionHeader, Spinner } from '../ui'

type Item = { kind: 'heading'; key: string; label: string; gateway: string | null } | { kind: 'card'; key: string; card: SessionCard }

function items(): Item[] {
  const spans = new Set(sessions().groups.map((g) => g.hostId)).size > 1
  return sessions().groups.flatMap((group): Item[] => [
    { kind: 'heading', key: `h:${group.key}`, label: group.label, gateway: spans ? (group.gateway ?? null) : null },
    ...group.cards.map((card): Item => ({ kind: 'card', key: card.key, card })),
  ])
}

function StateMark(props: { state: string }) {
  return (
    <>
      {props.state === 'working' ? (
        <Spinner tone="primary" />
      ) : props.state === 'attention' ? (
        <Icon name="circle-alert" size="md" tone="warning" />
      ) : (
        <View class={`size-2 rounded-full ${props.state === 'idle' ? 'bg-fg-3' : 'bg-fg-4 opacity-50'}`} />
      )}
    </>
  )
}

function Card(props: { card: SessionCard }) {
  return (
    <ListRow
      title={props.card.title}
      subtitle={props.card.detail}
      indent={props.card.depth > 0}
      leading={<StateMark state={props.card.state} />}
      trailing={props.card.unseen > 0 ? <Badge label={String(props.card.unseen)} tone="primary" /> : undefined}
      onPress={() =>
        nav.push({ name: 'session', hostId: props.card.hostId, sessionId: props.card.sessionId, title: props.card.title })
      }
      testID={`card-${props.card.key}`}
    />
  )
}

// A recycled cell: read `item()` inside bindings only, so the cell follows the item it shows.
function Row(props: { item: () => Item }) {
  const heading = () => {
    const it = props.item()
    return it.kind === 'heading' ? it : null
  }
  const card = () => {
    const it = props.item()
    return it.kind === 'card' ? it.card : null
  }
  return (
    <If when={heading()} else={<If when={card()}>{(c) => <Card card={c()} />}</If>}>
      {(h) => (
        <SectionHeader
          title={h().label}
          trailing={<If when={h().gateway}>{(g) => <Text class="line-clamp-1 text-xs text-fg-4">{g()}</Text>}</If>}
        />
      )}
    </If>
  )
}

function Probes() {
  return (
    <View class="gap-2 px-4 pt-2">
      <Each of={sessions().probes.filter((p) => p.error)} key={(p) => p.id}>
        {(probe) => (
          <Banner
            tone="danger"
            title={`${probe().name} does not answer`}
            description={probe().error ?? undefined}
            action={<Button label="Edit" size="sm" variant="ghost" onPress={() => nav.push({ name: 'gateway', id: probe().id })} />}
          />
        )}
      </Each>
    </View>
  )
}

function addGateway() {
  nav.push({ name: 'gateway', id: null })
}

// Every saved gateway's agents, grouped by project as the core's session list orders them.
export function Sessions() {
  const refreshing = signal(false)
  const refresh = () => {
    refreshing.set(true)
    Core.refresh()
    setTimeout(() => refreshing.set(false), 600)
  }
  return (
    <Page
      title="Agents"
      actions={
        <Menu label="More" trigger={(open) => <IconButton icon="ellipsis" label="More" selected={open()} />}>
          <MenuItem label="Gateways" icon="server" onSelect={() => nav.push({ name: 'gateways' })} />
          <MenuItem label="Gallery" icon="sparkles" onSelect={() => nav.push({ name: 'gallery' })} />
        </Menu>
      }
    >
      <If
        when={gateways()?.length !== 0}
        else={
          <Empty
            icon="server"
            title="No gateways"
            description="Add a gateway to see its agents."
            action={<Button label="Add gateway" variant="primary" icon="plus" onPress={addGateway} />}
          />
        }
      >
        <If
          when={gateways() && sessions().loaded}
          else={
            <View class="flex-1 items-center justify-center">
              <Spinner size="lg" />
            </View>
          }
        >
          <List
            each={items()}
            keyExtractor={(item) => item.key}
            estimatedItemSize={56}
            refreshing={refreshing()}
            onRefresh={refresh}
            header={<Probes />}
            empty={<Empty icon="bot" title="No agents" description="Agents you create on a gateway show here." />}
            class="flex-1 bg-background"
            contentClass="pb-[env(safe-area-inset-bottom)]"
            testID="sessions"
          >
            {(item) => <Row item={item} />}
          </List>
        </If>
      </If>
    </Page>
  )
}
