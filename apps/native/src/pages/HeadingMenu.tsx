import { signal, Text, type JSX } from 'nsh'
import { AlertDialog, ContextMenu, MenuItem as BaseMenuItem, type MenuButtonItem } from 'nsh/base'
import { Sessions as Core, type SessionGroup } from 'wd-core'
import { backdrop, popup } from '../ui/surface'
import { HeadingBinding, LATE_MS, token, type Held } from './HeadingBinding'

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
  const version = signal(0)
  const live = (): Held | null => {
    const { hostId, cwd, archived } = props.group
    return hostId && cwd ? { hostId, root: cwd, archived } : null
  }
  const shown = () => (version(), binding.shows(live()))
  const label = () => (shown()?.archived ? 'Unarchive project' : 'Archive project')
  const items = (): MenuButtonItem[] => [
    { id: `archive:${token(shown()) ?? ''}`, label: label(), icon: shown()?.archived ? 'tray.and.arrow.up' : 'archivebox' },
  ]
  const opened = () => {
    binding.open(live())
    version.set(version() + 1)
  }
  const closed = () => {
    const opening = binding.close()
    if (opening !== null) {
      setTimeout(() => (binding.expire(opening), version.set(version() + 1)), LATE_MS)
    }
  }
  const choose = (shows: string | null) => {
    const target = binding.take(shows)
    version.set(version() + 1)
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
        onSelect={({ id }) => choose(id.startsWith('archive:') ? id.slice('archive:'.length) : null)}
        class="flex-1"
        presentation="sheet"
        grabber
        popupClass={popup}
        backdropClass={backdrop}
        trigger={props.children}
      >
        <BaseMenuItem onSelect={() => choose(token(shown()))} class="min-h-11 flex-row items-center rounded-(--radius) px-3">
          <Text class="text-base text-foreground">{label()}</Text>
        </BaseMenuItem>
      </ContextMenu>
    </If>
  )
}
