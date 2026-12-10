import { Scroll, signal, Text, View } from 'nsh'
import { Session as Core, type McpList, type McpServer } from 'wd-core'
import { Badge, Banner, Button, Empty, ListRow, SectionHeader, Sheet, Spinner, type BadgeTone } from '../ui'

const TONE: Record<string, BadgeTone> = { connected: 'success', failed: 'danger', 'needs-auth': 'warning', pending: 'primary' }
const ACTION: Record<string, string> = { reconnect: 'Reconnect', enable: 'Enable', disable: 'Disable' }

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function Server(props: { server: McpServer; open: boolean; busy: boolean; onToggle: () => void; onAction: (action: string) => void }) {
  return (
    <View>
      <ListRow
        title={props.server.name}
        subtitle={props.server.tools ?? undefined}
        trailing={<Badge label={props.server.status} tone={TONE[props.server.tint] ?? 'neutral'} />}
        selected={props.open}
        onPress={props.onToggle}
        testID={`mcp-${props.server.name}`}
      />
      <If when={props.open}>
        <View class="gap-1 pb-3 pe-4 ps-4">
          <Each of={props.server.facts} key={(fact) => fact.label}>
            {(fact) => (
              <View class="flex-row gap-3 py-0.5">
                <Text class="w-24 text-sm text-fg-2">{fact().label}</Text>
                <Text class={`flex-1 text-sm ${fact().alert ? 'text-danger' : 'text-fg-3'}`}>{fact().value}</Text>
              </View>
            )}
          </Each>
          <If when={props.server.actions.length > 0}>
            <View class="flex-row gap-2 pt-2">
              <Each of={props.server.actions} key={(action) => action}>
                {(action) => (
                  <Button
                    label={ACTION[action()] ?? action()}
                    size="sm"
                    variant={action() === 'disable' ? 'outline' : 'secondary'}
                    disabled={props.busy}
                    onPress={() => props.onAction(action())}
                    testID={`mcp-${action()}`}
                  />
                )}
              </Each>
            </View>
          </If>
        </View>
      </If>
    </View>
  )
}

// The session's MCP servers by scope; a row opens its facts and what the engine lets the reader do to it.
export function McpSheet(props: { open: boolean; onClose: () => void; handle: number }) {
  const list = signal<McpList | null>(null)
  const failure = signal<string | null>(null)
  const busy = signal(false)
  const opened = signal<string | null>(null)
  const run = async (load: () => Promise<McpList>) => {
    busy.set(true)
    try {
      list.set(await load())
      failure.set(null)
    } catch (error) {
      failure.set(message(error))
    } finally {
      busy.set(false)
    }
  }
  void run(() => Core.mcpServers(props.handle))
  return (
    <Sheet
      open={props.open}
      onOpenChange={(open) => !open && props.onClose()}
      title="MCP servers"
      footer={
        <Button
          label="Refresh"
          variant="ghost"
          icon="refresh-cw"
          loading={busy()}
          onPress={() => void run(() => Core.mcpServers(props.handle))}
        />
      }
    >
      <If when={failure() ?? (list()?.sections.length ? list()!.error : null)}>
        {(text) => (
          <View class="px-4 pt-2">
            <Banner tone="danger" title="MCP servers" description={text()} />
          </View>
        )}
      </If>
      <If
        when={list()}
        else={
          <View class="items-center py-10">
            <Spinner size="lg" />
          </View>
        }
      >
        {(l) => (
          <If
            when={l().supported && l().sections.length > 0}
            else={
              <Empty
                icon="server"
                title={l().supported && !l().error ? 'No MCP servers' : 'Not reported'}
                description={
                  l().error ??
                  (l().supported ? 'This session has no MCP servers configured.' : "This session's engine does not report its MCP servers.")
                }
              />
            }
          >
            <Scroll class="flex-1">
              <View class="pb-6">
                <Each of={l().sections} key={(section) => section.title}>
                  {(section) => (
                    <View>
                      <SectionHeader title={section().title} />
                      <Each of={section().servers} key={(server) => server.name}>
                        {(server) => (
                          <Server
                            server={server()}
                            open={opened() === server().name}
                            busy={busy()}
                            onToggle={() => opened.set(opened() === server().name ? null : server().name)}
                            onAction={(action) => void run(() => Core.mcpAction(props.handle, server().name, action))}
                          />
                        )}
                      </Each>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          </If>
        )}
      </If>
    </Sheet>
  )
}
