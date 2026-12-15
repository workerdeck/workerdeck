import { Text, type JSX } from 'nsh'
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
  const label = () => (props.group.archived ? 'Unarchive project' : 'Archive project')
  const items = (): MenuButtonItem[] => [{ id: 'archive', label: label(), icon: props.group.archived ? 'tray.and.arrow.up' : 'archivebox' }]
  // Held when chosen: the cell is recycled and a poll can move the list under an open menu.
  const choose = () => {
    const { hostId, cwd, archived } = props.group
    if (hostId && cwd) {
      void run({ hostId, root: cwd, archived })
    }
  }
  return (
    <If when={props.group.hostId && props.group.cwd} else={props.children}>
      <ContextMenu
        items={items()}
        title={props.group.label}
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
