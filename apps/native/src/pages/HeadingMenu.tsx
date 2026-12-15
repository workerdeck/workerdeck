import { signal, Text, type JSX } from 'nsh'
import { AlertDialog, ContextMenu, MenuItem as BaseMenuItem, type MenuButtonItem } from 'nsh/base'
import { Sessions as Core, type SessionGroup } from 'wd-core'
import { backdrop, popup } from '../ui/surface'

type Held = { hostId: string; root: string; archived: boolean }

async function run(held: Held) {
  try {
    await Core.archiveProject(held.hostId, held.root, !held.archived)
  } catch (error) {
    await AlertDialog.show({ title: "That didn't work", description: String(error), actions: [{ id: 'ok', label: 'OK', role: 'cancel' }] })
  }
}

// A project heading's long-press menu: archive the project, or restore an archived one. A heading with no project
// (Earlier) has none.
export function HeadingMenu(props: { group: SessionGroup; children: JSX.Element }) {
  // What the menu acts on, bound when it opens: a poll can recycle the cell for another project, or archive this one,
  // while the menu is up, and the choice still means the project and the action it showed.
  const held = signal<Held | null>(null)
  const live = (): Held | null => {
    const { hostId, cwd, archived } = props.group
    return hostId && cwd ? { hostId, root: cwd, archived } : null
  }
  const bind = () => held.set(live())
  const shown = () => held()?.archived ?? props.group.archived
  const label = () => (shown() ? 'Unarchive project' : 'Archive project')
  const items = (): MenuButtonItem[] => [{ id: 'archive', label: label(), icon: shown() ? 'tray.and.arrow.up' : 'archivebox' }]
  const choose = () => {
    // A system menu that never reported opening acts on what it shows now.
    const target = held() ?? live()
    held.set(null)
    if (target) {
      void run(target)
    }
  }
  return (
    <If when={props.group.hostId && props.group.cwd} else={props.children}>
      <ContextMenu
        items={items()}
        title={props.group.label}
        onOpen={bind}
        onSelect={choose}
        class="flex-1"
        presentation="sheet"
        grabber
        popupClass={popup}
        backdropClass={backdrop}
        trigger={props.children}
      >
        <BaseMenuItem onSelect={choose} class="min-h-11 flex-row items-center rounded-(--radius) px-3">
          <Text class="text-base text-foreground">{label()}</Text>
        </BaseMenuItem>
      </ContextMenu>
    </If>
  )
}
