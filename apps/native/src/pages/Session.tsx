import { cleanup, colorScheme, effect, lifecycle, nativeComponent, platform as appPlatform, signal, Text, View, windowSize, type HeaderItem, type JSX } from 'nsh'
import { platform } from 'os'
import { Session as Core, Sessions, type Meter, type SessionCard, type SessionView } from 'wd-core'
import { nav } from '../nav'
import { GoalSheet } from './Goal'
import { LiveBar, SessionEmpty } from './LiveBar'
import { McpSheet } from './Mcp'
import { ContextSheet, InfoSheet, UsageSheet, type Panel } from './Meters'
import { pickerMenu, PickerButton } from './Pickers'
import { ParkedQuestions, PromptCard } from './Prompt'
import { sessions, sessionView } from '../store'
import { Banner, Button, Composer, Confetti, confirm, Empty, Face, IconButton, Menu, MenuItem, MenuSeparator, Page, Ring, Spinner, type Tone } from '../ui'

const Transcript = nativeComponent<{ session: number; inset: number; dark: boolean }, {}>('wd.transcript', { props: ['session', 'inset', 'dark'] })

const CONNECTION: Record<string, string> = {
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
  offline: 'Offline',
  unreachable: 'Gateway unreachable',
}

const DOT: Record<string, string> = {
  connecting: 'bg-warning',
  live: 'bg-success',
  reconnecting: 'bg-warning',
  offline: 'bg-danger',
  unreachable: 'bg-danger',
}

const SEVERITY: Record<string, Tone> = { warning: 'warning', error: 'danger' }

function Gauge(props: { meter: Meter; calm: Tone; onPress: () => void }) {
  return (
    <Ring
      fraction={props.meter.fill ?? null}
      label={props.meter.label}
      tone={SEVERITY[props.meter.severity] ?? props.calm}
      dim={props.meter.stale}
      accessibilityLabel={props.meter.accessibilityLabel}
      onPress={props.onPress}
    />
  )
}

// Under the header: the connection's dot, what the agent does and runs on, how long the open took, then the meters.
function StatusLine(props: { view: SessionView; onRetry: () => void; onOpen: (panel: Panel) => void }) {
  const live = () => props.view.connection === 'live'
  const waiting = () => props.view.connection === 'connecting' || props.view.connection === 'reconnecting'
  // The state stands under the name in the header, so the line carries only what the header does not.
  const facts = () => {
    const { pickers, queued } = props.view
    return [pickers.modelLabel, pickers.modeLabel, queued > 0 ? `${queued} queued` : null].filter(Boolean).join(' \u00B7 ')
  }
  return (
    <>
      <View class="h-8 flex-row items-center gap-2 px-4" testID="status-line">
        <View
          class={`size-2 rounded-full ${DOT[props.view.connection] ?? 'bg-fg-4'} ${waiting() || (live() && props.view.busy) ? 'animate-pulse motion-reduce:animate-none' : ''}`}
        />
        <Text class="text-xs font-medium text-fg-2">{CONNECTION[props.view.connection] ?? props.view.connection}</Text>
        <Text class="line-clamp-1 flex-1 text-xs text-fg-3">{facts()}</Text>
        <If when={props.view.timing}>{(timing) => <Text class="text-xs text-fg-4">{timing()}</Text>}</If>
        <If when={!live() && !waiting()}>
          <Button label="Retry" size="sm" variant="ghost" onPress={props.onRetry} />
        </If>
        <If when={props.view.meters.context}>{(meter) => <Gauge meter={meter()} calm="fg-3" onPress={() => props.onOpen('context')} />}</If>
        <Each of={props.view.meters.windows} key={(meter) => meter.key}>
          {(meter) => <Gauge meter={meter()} calm="primary" onPress={() => props.onOpen('usage')} />}
        </Each>
        <If when={props.view.meters.cost}>{(cost) => <Text class="text-xs text-fg-3">{cost()}</Text>}</If>
      </View>
      <If when={props.view.replay !== null}>
        <View class="h-0.5 bg-muted">
          <View class="h-full bg-primary" style={{ width: `${Math.round((props.view.replay ?? 0) * 100)}%` }} />
        </View>
      </If>
    </>
  )
}

// What the iOS bar keeps for the back button and the trailing items, beside the title.
const BAR_ITEMS = 190

// The header's title: the agent's face, its name, and its state under it, at the leading edge beside the back button.
// iOS centres a title view in the span its bar items leave, so there the view asks for the window's whole width: the
// bar cuts it to that span and the block starts where the span does.
function Title(props: { name: string; state: string; face?: JSX.Element }) {
  const ios = platform() === 'ios'
  return (
    <View class="h-9 flex-row items-center gap-2 ps-1" style={ios ? { width: windowSize().width } : undefined}>
      <View class="h-7 w-7">{props.face}</View>
      <View class="items-start" style={ios ? { maxWidth: Math.max(80, windowSize().width - BAR_ITEMS) } : undefined}>
        <Text role="header" class="line-clamp-1 text-base font-semibold text-foreground">
          {props.name}
        </Text>
        <Text class="h-4 line-clamp-1 text-xs text-fg-3">{props.state}</Text>
      </View>
    </View>
  )
}

// The More menu: the sheets it opens, then what still waits for its call in wd-core.
const SHEETS = [
  { panel: 'context', label: 'Context', symbol: 'chart.pie', icon: 'circle' },
  { panel: 'usage', label: 'Usage', symbol: 'gauge', icon: 'history' },
  { panel: 'info', label: 'Session info', symbol: 'info.circle', icon: 'info' },
  { panel: 'mcp', label: 'MCP servers', symbol: 'server.rack', icon: 'server' },
] as const

interface PromptBarProps {
  handle: number | null
  view: Pick<SessionView, 'prompt' | 'questions' | 'live' | 'presence'> | null
  hostId: string
}

export function PromptBar(props: PromptBarProps) {
  const inline = () =>
    appPlatform.os === 'ios' && (props.view?.prompt ? props.view.prompt.kind === 'question' : !!props.view?.questions?.length)
  return (
    <View class={inline() ? 'flex-row-reverse items-center bg-background pe-2' : ''}>
      <If when={props.handle}>
        {(opened) => (
          <Each of={props.view?.prompt ? [props.view!.prompt!] : []} key={(p) => p.requestId}>
            {(prompt) => <PromptCard handle={opened()} prompt={prompt()} questionCount={props.view?.live?.questionCount} />}
          </Each>
        )}
      </If>
      <If when={props.handle && props.view?.questions?.length}>
        <ParkedQuestions blocked={!!props.view?.prompt} handle={props.handle!} packs={props.view?.questions ?? []} />
      </If>
      <LiveBar inline={inline()} live={props.view?.live} presence={props.view?.presence} hostId={props.hostId} />
    </View>
  )
}

// One session: the native transcript renderer over the Rust session worker, and a composer under it.
export function Session(props: { hostId: string; sessionId: string; title: string }) {
  const handle = signal<number | null>(null)
  const failure = signal<string | null>(null)
  const dismissed = signal<string | null>(null)
  const failed = signal<string | null>(null)
  const draft = signal('')
  let gone = false
  void Core.open(props.hostId, props.sessionId).then(
    (opened) => (gone ? void Core.close(opened) : handle.set(opened)),
    (error: unknown) => failure.set(String(error)),
  )
  effect(() => {
    const opened = handle()
    if (opened !== null) {
      void Core.setFocused(opened, lifecycle() === 'active')
    }
  })
  effect(() => {
    const opened = handle()
    if (opened !== null) {
      void Core.draftChanged(opened, draft(), false)
    }
  })
  cleanup(() => {
    gone = true
    const last = view()
    void Sessions.markRead(props.hostId, props.sessionId, last?.conversation ?? null, last?.items ?? null)
    const opened = handle()
    if (opened !== null) {
      void Core.draftGone(opened)
      void Core.close(opened)
    }
  })

  const view = () => sessionView(handle())
  const error = () => {
    const text = failed() ?? view()?.error ?? null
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
  // A filter can hide the card while its screen is open: the last one seen keeps the header's face and the menus.
  let seen: SessionCard | undefined
  const card = () => {
    const live = sessions()
      .groups.flatMap((group) => group.cards)
      .find((c) => c.hostId === props.hostId && c.sessionId === props.sessionId)
    seen = live ?? seen
    return seen
  }
  const panel = signal<Panel | null>(null)
  effect(() => {
    const opened = handle()
    if (opened !== null && panel() === 'usage') {
      void Core.refreshUsage(opened)
    }
  })
  // The card is held at the choice: polls move cards while the alert is up.
  const act = async (action: 'new-conversation' | 'delete') => {
    const held = card()
    if (!held) {
      return
    }
    const target = { hostId: held.hostId, sessionId: held.sessionId, agentId: held.agentId ?? null, conversation: held.conversation }
    if (action === 'delete') {
      const sure = await confirm({
        title: `Delete ${held.title}?`,
        description: 'The agent and its conversations go. This cannot be undone.',
        action: 'Delete',
        destructive: true,
      })
      if (!sure) {
        return
      }
    }
    try {
      await Sessions.act(target, action, null)
      if (action === 'delete') {
        nav.pop()
      }
    } catch (error) {
      failed.set(String(error))
    }
  }
  const attached = () => handle() !== null && view() !== null
  // A conversation with nothing in it yet, or only the agent's context reset: the empty state stands in for it.
  const empty = () => {
    const v = view()
    return !!v && v.connection === 'live' && v.replay === null && v.state !== 'starting' && (v.items === 0 || !!v.resetNotice)
  }
  const goalCall = async (call: (opened: number) => Promise<void>) => {
    const opened = handle()
    if (opened === null) {
      return
    }
    try {
      await call(opened)
    } catch (e) {
      failed.set(e instanceof Error ? e.message : String(e))
    }
  }
  // Set (or Replace) stays in the menu from the first frame; Pause, Resume and Clear follow the goal.
  const goalItems = () => {
    const v = view()
    const goal = v?.goal ?? null
    const open = goal !== null && goal.state !== 'met'
    const pausable = !!v?.goals?.pause && (goal?.state === 'active' || goal?.state === 'paused')
    return [
      { label: open ? 'Replace goal' : 'Set goal', symbol: 'target', icon: 'target' as const, disabled: !v?.goals, onSelect: () => panel.set('goal') },
      ...(pausable
        ? [
            goal!.state === 'active'
              ? { label: 'Pause goal', symbol: 'pause', icon: 'pause' as const, disabled: false, onSelect: () => void goalCall((h) => Core.pauseGoal(h, true)) }
              : { label: 'Resume goal', symbol: 'play', icon: 'play' as const, disabled: false, onSelect: () => void goalCall((h) => Core.pauseGoal(h, false)) },
          ]
        : []),
      ...(goal && v?.goals ? [{ label: 'Clear goal', symbol: 'xmark.circle', icon: 'circle-x' as const, disabled: false, onSelect: () => void goalCall(Core.clearGoal) }] : []),
    ]
  }
  const items = (): HeaderItem[] => {
    const opened = handle()
    const v = view()
    const more: HeaderItem = {
      key: 'more',
      symbol: 'ellipsis',
      label: 'More',
      menu: [
        { label: 'New conversation', symbol: 'square.and.pencil', disabled: !card()?.canNewConversation, onSelect: () => void act('new-conversation') },
        ...goalItems().map((item) => ({ label: item.label, symbol: item.symbol, disabled: item.disabled, onSelect: item.onSelect })),
        ...SHEETS.map((item) => ({ label: item.label, symbol: item.symbol, disabled: v === null, onSelect: () => panel.set(item.panel) })),
        { label: 'Delete agent', symbol: 'trash', destructive: true, disabled: !card()?.agentId, onSelect: () => void act('delete') },
      ],
    }
    // The same keys, menus and enabled state from the first frame: a changed list makes iOS rebuild the bar
    // buttons, and its glass morph then bounces the back button after the push.
    const ready = opened !== null && v !== null && v.enabled
    const options = ready ? pickerMenu(opened, v.pickers) : [{ label: 'Connecting', disabled: true }]
    return [more, { key: 'options', symbol: 'slider.horizontal.3', label: 'Model and mode', menu: options }]
  }
  const dock = signal(0)
  const retry = () => {
    const opened = handle()
    if (opened !== null) {
      void Core.reconnect(opened)
    }
  }

  return (
    <Page
      title={props.title}
      titleView={
        <Title
          name={props.title}
          state={view()?.status ?? ''}
          face={<If when={card()?.face}>{(face) => <Face face={face()} size={28} />}</If>}
        />
      }
      onBack={() => nav.pop()}
      items={items()}
      actions={
        <View class="flex-row items-center">
          <If when={attached()}>
            <PickerButton handle={handle()!} pickers={view()!.pickers} disabled={!view()!.enabled} />
          </If>
          <Menu label="More" trigger={(open) => <IconButton icon="ellipsis" label="More" selected={open()} testID="session-more" />}>
            <MenuItem label="New conversation" icon="pencil" disabled={!card()?.canNewConversation} onSelect={() => void act('new-conversation')} />
            <Each of={goalItems()} key={(item) => item.label}>
              {(item) => <MenuItem label={item().label} icon={item().icon} disabled={item().disabled} onSelect={item().onSelect} />}
            </Each>
            <Each of={SHEETS} key={(item) => item.panel}>
              {(item) => <MenuItem label={item().label} icon={item().icon} disabled={!view()} onSelect={() => panel.set(item().panel)} />}
            </Each>
            <MenuSeparator />
            <MenuItem label="Delete agent" icon="trash-2" destructive disabled={!card()?.agentId} onSelect={() => void act('delete')} />
          </Menu>
        </View>
      }
    >
      <View class="flex-1 bg-background">
        <If when={view()}>{(v) => <StatusLine view={v()} onRetry={retry} onOpen={panel.set} />}</If>
        <If when={error()}>
          {(text) => (
            <View class="px-4 pt-2">
              <Banner
                tone="danger"
                title={failed() ? "That didn't work" : 'The gateway reported an error'}
                description={text()}
                action={<Button label="Dismiss" size="sm" variant="ghost" onPress={() => (failed() ? failed.set(null) : dismissed.set(text()))} />}
              />
            </View>
          )}
        </If>
        <View class="flex-1 justify-end">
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
                when={platform() === 'ios' || platform() === 'android'}
                else={
                  <Empty
                    icon="terminal"
                    title="No transcript renderer yet"
                    description={`${view()?.items ?? 0} items received. The transcript on this platform comes next.`}
                  />
                }
              >
                <>
                  <Transcript session={opened()} inset={dock()} dark={colorScheme() === 'dark'} class="absolute inset-0" testID="transcript" />
                  <If when={empty()}>
                    <View class="absolute inset-x-0 top-0 bg-background">
                      <SessionEmpty cwd={view()?.cwd} notice={view()?.resetNotice} />
                    </View>
                  </If>
                </>
              </If>
            )}
          </If>
          <View style={{ marginBottom: 'env(keyboard-inset-height)' }}>
            <Confetti fresh={view()?.freshAllows} />
            <View class={view()?.prompt ? 'bg-background' : ''} onLayout={(e) => dock.set(e.bounds.size.height)}>
              <PromptBar handle={handle()} view={view()} hostId={props.hostId} />
              <Composer
                value={draft()}
                onChange={draft.set}
                onSend={send}
                onStop={stop}
                busy={view()?.busy}
                placeholder="Message"
                disabled={!view()?.enabled}
                testID="composer"
              />
            </View>
          </View>
        </View>
        <If when={view()}>
          {(v) => (
            <>
              <ContextSheet open={panel() === 'context'} onClose={() => panel.set(null)} usage={v().usage} />
              <UsageSheet open={panel() === 'usage'} onClose={() => panel.set(null)} usage={v().usage} />
              <InfoSheet open={panel() === 'info'} onClose={() => panel.set(null)} title={props.title} facts={v().info} />
              <If when={panel() === 'mcp'}>
                <McpSheet open onClose={() => panel.set(null)} handle={v().handle} />
              </If>
              <If when={panel() === 'goal' ? v().goals : null}>
                {(caps) => (
                  <GoalSheet
                    open
                    onClose={() => panel.set(null)}
                    handle={v().handle}
                    caps={caps()}
                    replacing={v().goal && v().goal!.state !== 'met' ? v().goal! : null}
                  />
                )}
              </If>
            </>
          )}
        </If>
      </View>
    </Page>
  )
}
