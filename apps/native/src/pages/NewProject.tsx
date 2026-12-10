import { Scroll, signal, Text, View } from 'nsh'
import { Sessions, type Folder } from 'wd-core'
import { nav } from '../nav'
import { gateways } from '../store'
import { Banner, Button, Empty, Field, ListRow, Page, Select, Sheet, Spinner, Icon } from '../ui'

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// Walks the gateway's folders from its roots; Choose takes the folder on screen.
function FolderPicker(props: { hostId: string; onPick: (path: string) => void; onClose: () => void }) {
  const folder = signal<Folder | null>(null)
  const failure = signal<string | null>(null)
  const trail = signal<string[]>([])
  const go = async (path: string | null) => {
    folder.set(null)
    try {
      folder.set(await Sessions.folders(props.hostId, path))
      failure.set(null)
    } catch (error) {
      failure.set(message(error))
    }
  }
  void go(null)
  const enter = (path: string) => {
    trail.set([...trail(), folder()?.path ?? ''])
    void go(path)
  }
  const up = () => {
    const back = trail()
    trail.set(back.slice(0, -1))
    void go(back.at(-1) || null)
  }
  return (
    <Sheet
      open
      onOpenChange={(open) => !open && props.onClose()}
      title={folder()?.path?.split('/').at(-1) || 'Folders'}
      detents={['large']}
      footer={
        <>
          <Button label="Back" variant="ghost" icon="arrow-left" disabled={trail().length === 0} onPress={up} />
          <Button
            label="Choose"
            variant="primary"
            disabled={!folder()?.path}
            onPress={() => {
              props.onPick(folder()!.path!)
              props.onClose()
            }}
            testID="folder-choose"
          />
        </>
      }
    >
      <If when={failure()}>
        {(text) => (
          <View class="px-4 pt-2">
            <Banner tone="danger" title="Could not read the folder" description={text()} />
          </View>
        )}
      </If>
      <If
        when={folder()}
        else={
          <If when={!failure()}>
            <View class="items-center py-10">
              <Spinner size="lg" />
            </View>
          </If>
        }
      >
        {(f) => (
          <If
            when={!f().unavailable}
            else={
              <Empty
                icon="folder"
                title="No folders to browse"
                description="This gateway serves no files. Type the folder's path instead."
              />
            }
          >
            <If when={f().path}>{(path) => <Text class="px-4 pt-2 font-mono text-xs text-fg-3">{path()}</Text>}</If>
            <Scroll class="flex-1">
              <View class="pb-6">
                <Each of={f().entries} key={(entry) => entry.path}>
                  {(entry) => (
                    <ListRow
                      title={entry().name}
                      leading={<Icon name="folder" tone="fg-3" />}
                      chevron
                      onPress={() => enter(entry().path)}
                      testID={`folder-${entry().name}`}
                    />
                  )}
                </Each>
                <If when={f().entries.length === 0}>
                  <Text class="px-4 py-6 text-sm text-fg-3">No folders in here.</Text>
                </If>
              </View>
            </Scroll>
          </If>
        )}
      </If>
    </Sheet>
  )
}

// New project: a gateway, a folder on it and an optional name. Agents come later, from the project's heading.
export function NewProject() {
  const saved = gateways() ?? []
  const host = signal<string | null>(saved[0]?.id ?? null)
  const dir = signal('')
  const name = signal('')
  const error = signal<string | null>(null)
  const busy = signal(false)
  const picking = signal(false)
  const folder = () => {
    const typed = dir().trim()
    return typed.length > 1 ? typed.replace(/\/+$/, '') || '/' : typed
  }
  const create = async () => {
    const id = host()
    if (!id) {
      return
    }
    busy.set(true)
    try {
      await Sessions.createProject(id, folder(), name())
      nav.pop()
    } catch (e) {
      error.set(`Could not create the project: ${message(e)}`)
    } finally {
      busy.set(false)
    }
  }
  return (
    <Page title="New project" onBack={() => nav.pop()}>
      <Scroll class="flex-1 bg-background" contentClass="gap-6 p-4 pb-[env(safe-area-inset-bottom)]" keyboardShouldPersistTaps="handled">
        <View class="gap-4">
          <If when={saved.length > 1}>
            <Select
              label="Gateway"
              value={host()}
              options={saved.map((g) => ({ value: g.id, title: g.name }))}
              onChange={(value) => host.set(value)}
            />
          </If>
          <Field
            label="Folder"
            value={dir()}
            onChange={(value) => {
              error.set(null)
              dir.set(value)
            }}
            error={error()}
            placeholder="/Users/you/projects/app"
            autoCapitalize="none"
            returnKeyType="next"
            testID="project-folder"
          />
          <Button
            label="Browse folders"
            variant="outline"
            icon="folder"
            disabled={!host()}
            onPress={() => picking.set(true)}
            testID="project-browse"
          />
          <Field
            label="Name"
            value={name()}
            onChange={(value) => name.set(value)}
            help="Optional. The folder names it otherwise. Saved as .workerdeck.json when the folder has no project yet."
            returnKeyType="done"
            onSubmit={() => void create()}
            testID="project-name"
          />
        </View>
        <Button
          label="Create project"
          variant="primary"
          size="lg"
          loading={busy()}
          disabled={!host() || !folder().startsWith('/')}
          onPress={() => void create()}
          testID="project-create"
        />
        <Text class="text-sm text-muted-foreground">Add agents from the project's heading once it shows in the list.</Text>
      </Scroll>
      <If when={picking() ? host() : null}>{(id) => <FolderPicker hostId={id()} onPick={dir.set} onClose={() => picking.set(false)} />}</If>
    </Page>
  )
}
