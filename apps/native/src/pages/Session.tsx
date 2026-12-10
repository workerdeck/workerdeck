import { cleanup, nativeComponent, signal, Text, View } from 'nsh'
import { platform } from 'os'
import { Session as Core, Sessions, type SessionView } from 'wd-core'
import { nav } from '../nav'
import { PickerBar } from './Pickers'
import { PromptCard } from './Prompt'
import { sessionView } from '../store'
import { Banner, Button, Composer, Empty, IconButton, Page, Spinner } from '../ui'

const Transcript = nativeComponent<{ session: number }, {}>('wd.transcript', { props: ['session'] })

const CONNECTION: Record<string, string> = {
  connecting: 'Connecting',
  reconnecting: 'Reconnecting',
  offline: 'Offline',
  unreachable: 'Gateway unreachable',
}

function Status(props: { view: SessionView; onRetry: () => void }) {
  const waiting = () => props.view.connection === 'connecting' || props.view.connection === 'reconnecting'
  return (
    <>
      <If when={props.view.connection !== 'live'}>
        <View class="h-9 flex-row items-center gap-2 border-b border-border px-4">
          <If when={waiting()}>
            <Spinner />
          </If>
          <Text class="flex-1 text-sm text-fg-3">{CONNECTION[props.view.connection] ?? props.view.connection}</Text>
          <If when={!waiting()}>
            <Button label="Retry" size="sm" variant="ghost" onPress={props.onRetry} />
          </If>
        </View>
      </If>
      <If when={props.view.replay !== null}>
        <View class="h-0.5 bg-muted">
          <View class="h-full bg-primary" style={{ width: `${Math.round((props.view.replay ?? 0) * 100)}%` }} />
        </View>
      </If>
    </>
  )
}

// One session: the native transcript renderer over the Rust session worker, and a composer under it.
export function Session(props: { hostId: string; sessionId: string; title: string }) {
  const handle = signal<number | null>(null)
  const failure = signal<string | null>(null)
  const dismissed = signal<string | null>(null)
  const draft = signal('')
  let gone = false
  void Core.open(props.hostId, props.sessionId).then(
    (opened) => (gone ? void Core.close(opened) : handle.set(opened)),
    (error: unknown) => failure.set(String(error)),
  )
  cleanup(() => {
    gone = true
    void Sessions.markRead(props.hostId, props.sessionId)
    const opened = handle()
    if (opened !== null) {
      void Core.close(opened)
    }
  })

  const view = () => sessionView(handle())
  const error = () => {
    const text = view()?.error ?? null
    return text !== dismissed() ? text : null
  }
  const send = () => {
    const opened = handle()
    const text = draft().trim()
    if (opened === null || !text) {
      return
    }
    void Core.send(opened, text)
    draft.set('')
  }
  const stop = () => {
    const opened = handle()
    if (opened !== null) {
      void Core.interrupt(opened)
    }
  }
  const retry = () => {
    const opened = handle()
    if (opened !== null) {
      void Core.reconnect(opened)
    }
  }

  return (
    <Page
      title={props.title}
      onBack={() => nav.pop()}
      actions={
        <If when={view()?.busy}>
          <IconButton icon="square" label="Stop" onPress={stop} testID="session-stop" />
        </If>
      }
    >
      <View class="flex-1 bg-background">
        <If when={view()}>{(v) => <Status view={v()} onRetry={retry} />}</If>
        <If when={error()}>
          {(text) => (
            <View class="px-4 pt-2">
              <Banner
                tone="danger"
                title="The gateway reported an error"
                description={text()}
                action={<Button label="Dismiss" size="sm" variant="ghost" onPress={() => dismissed.set(text())} />}
              />
            </View>
          )}
        </If>
        <If
          when={handle()}
          else={
            <If
              when={failure()}
              else={
                <View class="flex-1 items-center justify-center">
                  <Spinner size="lg" />
                </View>
              }
            >
              {(text) => <Empty icon="circle-alert" title="Could not open this session" description={text()} />}
            </If>
          }
        >
          {(opened) => (
            <If
              when={platform() === 'ios'}
              else={
                <Empty
                  icon="terminal"
                  title="No transcript renderer yet"
                  description={`${view()?.items ?? 0} items received. The transcript on this platform comes next.`}
                />
              }
            >
              <Transcript session={opened()} class="flex-1" testID="transcript" />
            </If>
          )}
        </If>
        <If when={handle()}>
          {(opened) => (
            <Each of={view()?.prompt ? [view()!.prompt!] : []} key={(p) => p.requestId}>
              {(prompt) => <PromptCard handle={opened()} prompt={prompt()} />}
            </Each>
          )}
        </If>
        <Composer
          value={draft()}
          onChange={draft.set}
          onSend={send}
          placeholder="Message"
          disabled={!view()?.enabled}
          accessory={
            <If when={handle()}>
              {(opened) => (
                <If when={view()}>{(v) => <PickerBar handle={opened()} pickers={v().pickers} disabled={!v().enabled} />}</If>
              )}
            </If>
          }
          testID="composer"
        />
      </View>
    </Page>
  )
}
