import { signal, Text, type JSX } from 'nsh'
import { AlertDialog, ContextMenu, MenuItem as BaseMenuItem, type MenuButtonItem } from 'nsh/base'
import { Sessions as Core, type SessionGroup } from 'wd-core'
import { backdrop, popup } from '../ui/surface'
import { HeadingBinding, itemId, LATE_MS, type Held } from './HeadingBinding'

async function run(held: Held) {
  try {
    await Core.archiveProject(held.hostId, held.root, !held.archived)
  } catch (error) {
    await AlertDialog.show({ title: "That didn't work", description: String(error), actions: [{ id: 'ok', label: 'OK', role: 'cancel' }] })
  }
}

// A project heading's long-press menu: archive the project, or restore an archived one. A heading with no project
// (Earlier) has none. The cell is recycled and polls move the list under an open menu, so a choice acts on what the
// menu was opened on (`HeadingBinding`), or on nothing.
export function HeadingMenu(props: { group: SessionGroup; children: JSX.Element }) {
  const binding = new HeadingBinding()
  const live = (): Held | null => {
    const { hostId, cwd, archived } = props.group
    return hostId && cwd ? { hostId, root: cwd, archived } : null
  }
  const label = () => (props.group.archived ? 'Unarchive project' : 'Archive project')
  const items = (): MenuButtonItem[] => [{ id: itemId(live()), label: label(), icon: props.group.archived ? 'tray.and.arrow.up' : 'archivebox' }]
  // The drawn menu's item, shown from the open menu's binding.
  const drawn = signal<{ id: string; label: string } | null>(null)
  const opened = () => {
    binding.open(live())
    const id = binding.openItem()
    drawn.set(id ? { id, label: label() } : null)
  }
  const closed = () => {
    const opening = binding.close()
    if (opening !== null) {
      setTimeout(() => binding.expire(opening), LATE_MS)
    }
  }
  const choose = (id: string | null) => {
    const target = id ? binding.take(id) : null
    if (target) {
      void run(target)
    }
  }
  return (
    <If when={props.group.hostId && props.group.cwd} else={props.children}>
      <ContextMenu
        items={items()}
        title={props.group.label}
        onOpen={opened}
        onClose={closed}
        onSelect={({ id }) => choose(id)}
        class="flex-1"
        presentation="sheet"
        grabber
        popupClass={popup}
        backdropClass={backdrop}
        trigger={props.children}
      >
        <BaseMenuItem onSelect={() => choose(drawn()?.id ?? null)} class="min-h-11 flex-row items-center rounded-(--radius) px-3">
          <Text class="text-base text-foreground">{drawn()?.label ?? label()}</Text>
        </BaseMenuItem>
      </ContextMenu>
    </If>
  )
}
