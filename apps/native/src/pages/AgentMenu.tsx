import { signal, Text, View, type JSX } from 'nsh'
import { AlertDialog, ContextMenu, MenuItem as BaseMenuItem, type MenuButtonItem } from 'nsh/base'
import { Sessions as Core, type SessionCard } from 'wd-core'
import { Button, confirm, Dialog, Face, Field, ModelBadge } from '../ui'
import { backdrop, popup } from '../ui/surface'

type Action = { id: string; label: string; icon: string; destructive?: boolean; shown: (card: SessionCard) => boolean }

const ACTIONS: Action[] = [
  { id: 'rename', label: 'Rename', icon: 'pencil', shown: (c) => !!c.agentId },
  { id: 'new-conversation', label: 'New conversation', icon: 'arrow.counterclockwise', shown: (c) => c.canNewConversation },
  { id: 'new-face', label: 'New face', icon: 'face.smiling', shown: (c) => !!c.agentId },
  { id: 'sleep', label: 'Put to sleep', icon: 'moon.zzz', shown: (c) => c.canSleep },
  { id: 'delete', label: 'Delete agent', icon: 'trash', destructive: true, shown: (c) => !!c.agentId },
]

function items(card: SessionCard): MenuButtonItem[] {
  const shown = ACTIONS.filter((a) => a.shown(card))
  const main = shown.filter((a) => !a.destructive).map((a) => ({ id: a.id, label: a.label, icon: a.icon }))
  const danger = shown.filter((a) => a.destructive).map((a) => ({ id: a.id, label: a.label, icon: a.icon, destructive: true }))
  return [
    { id: 'open', label: 'Open', icon: 'arrow.up.right' },
    { id: 'main', label: '', inline: true, items: main },
    ...(danger.length > 0 ? [{ id: 'danger', label: '', inline: true, items: danger }] : []),
  ]
}

type Target = { hostId: string; sessionId: string; agentId: string | null; conversation: number; title: string }

function target(card: SessionCard): Target {
  return { hostId: card.hostId, sessionId: card.sessionId, agentId: card.agentId ?? null, conversation: card.conversation, title: card.title }
}

async function run(held: Target, action: string, text?: string) {
  try {
    const { title: _title, ...on } = held
    await Core.act(on, action, text ?? null)
  } catch (error) {
    await AlertDialog.show({ title: "That didn't work", description: String(error), actions: [{ id: 'ok', label: 'OK', role: 'cancel' }] })
  }
}

// What the system lifts beside the menu: the agent at a glance.
function Peek(props: { card: SessionCard }) {
  return (
    <View class="w-[300px] gap-3 rounded-2xl bg-card p-4">
      <View class="flex-row items-center gap-3">
        <If when={props.card.face}>{(face) => <Face face={face()} size={56} context />}</If>
        <View class="min-w-0 flex-1 gap-1">
          <Text class="line-clamp-1 text-lg font-semibold text-foreground">{props.card.title}</Text>
          <If when={props.card.modelLetter}>
            {(letter) => (
              <ModelBadge
                mark={props.card.mark}
                letter={letter()}
                version={props.card.modelVersion}
                label={props.card.modelLabel}
                tinted={props.card.markTinted}
              />
            )}
          </If>
        </View>
      </View>
      <Text class="line-clamp-3 text-sm text-fg-2">{props.card.detail}</Text>
      <View class="flex-row flex-wrap gap-x-4 gap-y-1">
        <Text class="text-xs text-fg-3">{props.card.stateLabel}</Text>
        <If when={props.card.contextPercent !== null && props.card.contextPercent !== undefined}>
          <Text class="text-xs tabular-nums text-fg-3">{`${Math.round(props.card.contextPercent ?? 0)}% context`}</Text>
        </If>
        <If when={props.card.cost}>{(cost) => <Text class="text-xs tabular-nums text-fg-3">{cost()}</Text>}</If>
      </View>
    </View>
  )
}

// A card's long-press menu: the system's context menu with the agent's peek on iOS, the drawn menu elsewhere.
export function AgentMenu(props: { card: SessionCard; onOpen: () => void; children: JSX.Element }) {
  // The card a choice was made on, held: the cell is recycled and polls move cards while a dialog is open.
  const renaming = signal<Target | null>(null)
  const name = signal('')
  const choose = async (id: string) => {
    const held = target(props.card)
    if (id === 'open') {
      props.onOpen()
    } else if (id === 'rename') {
      name.set(held.title)
      renaming.set(held)
    } else if (id === 'delete') {
      const sure = await confirm({
        title: `Delete ${held.title}?`,
        description: 'The agent and its conversations go. This cannot be undone.',
        action: 'Delete',
        destructive: true,
      })
      if (sure) {
        await run(held, id)
      }
    } else {
      await run(held, id)
    }
  }
  const rename = async () => {
    const held = renaming()
    renaming.set(null)
    if (held && name().trim() && name().trim() !== held.title) {
      await run(held, 'rename', name())
    }
  }
  return (
    <>
      <ContextMenu
        items={items(props.card)}
        title={props.card.title}
        preview={<Peek card={props.card} />}
        onSelect={({ id }) => void choose(id)}
        onPreviewPress={props.onOpen}
        presentation="sheet"
        grabber
        popupClass={popup}
        backdropClass={backdrop}
        trigger={props.children}
      >
        <Each of={ACTIONS.filter((a) => a.shown(props.card))} key={(a) => a.id}>
          {(action) => (
            <BaseMenuItem
              onSelect={() => void choose(action().id)}
              destructive={action().destructive}
              class="min-h-11 flex-row items-center rounded-(--radius) px-3"
            >
              <Text class={`text-base ${action().destructive ? 'text-destructive' : 'text-foreground'}`}>{action().label}</Text>
            </BaseMenuItem>
          )}
        </Each>
      </ContextMenu>
      <Dialog
        open={renaming() !== null}
        onOpenChange={(open) => !open && renaming.set(null)}
        title="Rename agent"
        footer={
          <>
            <Button label="Cancel" variant="ghost" onPress={() => renaming.set(null)} />
            <Button label="Rename" variant="primary" disabled={!name().trim()} onPress={() => void rename()} />
          </>
        }
      >
        <Field label="Name" value={name()} onChange={name.set} returnKeyType="done" onSubmit={() => void rename()} />
      </Dialog>
    </>
  )
}
