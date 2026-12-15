import { colorScheme, nativeComponent, Scroll, setColorScheme, signal, Text, View, type JSX } from 'nsh'
import {
  Badge,
  Chip,
  Banner,
  Button,
  ButtonRow,
  confirm,
  Dialog,
  Empty,
  Field,
  Icon,
  IconButton,
  ListRow,
  Menu,
  Page,
  MenuItem,
  MenuSeparator,
  SectionHeader,
  Select,
  Separator,
  Sheet,
  Spinner,
  Submenu,
  Switch,
} from '../ui'
import { Core, type Goal } from 'wd-core'
import { platform } from 'os'
import { nav } from '../nav'
import { GoalSheet } from './Goal'
import { PickerButton } from './Pickers'
import { PICKERS } from './PromptSamples'
import { PromptSamples } from './PromptSamples'

const Probe = nativeComponent<{ text: string }, {}>('wd.probe', { props: ['text'] })

function dark() {
  return colorScheme() === 'dark'
}

function Section(props: { title: string; children: JSX.Element }) {
  return (
    <View class="gap-3">
      <Text role="header" class="text-sm font-medium text-muted-foreground">
        {props.title}
      </Text>
      {props.children}
    </View>
  )
}

// Every ui control in its variants, sizes and states: review a control here before a feature uses it.
const GOAL: Goal = {
  text: 'All tests in packages/core pass',
  state: 'active',
  stateText: 'Active',
  setBy: 'You',
  tokensText: '12.0k of 50.0k',
  timeText: null,
  lastReason: null,
  tokenBudget: 50000,
  hint: null,
}

export function Gallery() {
  const goal = signal(false)
  const name = signal('')
  const tried = signal(false)
  const live = signal(true)
  const engine = signal<string | null>('claude')
  const sheet = signal(false)
  const dialog = signal(false)
  const last = signal('Nothing chosen')
  return (
    <Page
      title="Gallery"
      onBack={() => nav.pop()}
      items={
        platform() === 'ios'
          ? [
              {
                key: 'appearance',
                symbol: dark() ? 'sun.max' : 'moon',
                label: dark() ? 'Light appearance' : 'Dark appearance',
                onPress: () => setColorScheme(dark() ? 'light' : 'dark'),
              },
            ]
          : undefined
      }
      actions={
        platform() === 'ios' ? undefined : (
          <IconButton
            icon={dark() ? 'sun' : 'moon'}
            label={dark() ? 'Light appearance' : 'Dark appearance'}
            onPress={() => setColorScheme(dark() ? 'light' : 'dark')}
          />
        )
      }
    >
      <Scroll class="flex-1 bg-background" contentClass="gap-6 p-4 pb-[env(safe-area-inset-bottom)]">
        <Text class="text-sm text-muted-foreground">WorkerDeck, protocol {Core.protocolVersion()}</Text>

        <Section title="Prompts">
          <PromptSamples />
        </Section>

        <Section title="Model and mode">
          <PickerButton handle={0} pickers={PICKERS} />
        </Section>

        <Section title="Goal">
          <Button label="Replace goal" variant="secondary" icon="target" onPress={() => goal.set(true)} testID="sample-goal" />
          <If when={goal()}>
            <GoalSheet open onClose={() => goal.set(false)} handle={0} caps={{ pause: true, budget: true }} replacing={GOAL} />
          </If>
        </Section>

        <Section title="Buttons">
          <ButtonRow>
            <Button label="Cancel" variant="secondary" />
            <Button label="Create" variant="primary" />
          </ButtonRow>
          <View class="flex-row flex-wrap gap-2">
            <Button label="Outline" variant="outline" />
            <Button label="Ghost" variant="ghost" icon="refresh-cw" />
            <Button label="Delete" variant="danger" icon="trash-2" />
            <Button label="Disabled" disabled />
            <Button label="Sending" variant="primary" loading />
          </View>
          <View class="flex-row items-center gap-2">
            <Button label="Small" size="sm" />
            <Button label="Medium" />
            <Button label="Large" size="lg" />
          </View>
          <View class="flex-row items-center gap-2">
            <IconButton icon="plus" label="New agent" />
            <IconButton icon="settings" label="Settings" variant="outline" />
            <IconButton icon="bookmark" label="Bookmark" selected />
            <IconButton icon="x" label="Dismiss" size="sm" />
            <IconButton icon="send" label="Send" disabled />
          </View>
        </Section>

        <Section title="Fields">
          <Field
            label="Name"
            value={name()}
            onChange={name.set}
            placeholder="WD-Review"
            error={tried() && !name().trim() ? 'Enter a name.' : null}
            returnKeyType="done"
            onSubmit={() => tried.set(true)}
          />
          <Field label="Gateway" value="https://mac.tail.ts.net" onChange={() => {}} help="The address the app reaches the gateway at." />
          <Select
            label="Engine"
            value={engine()}
            onChange={engine.set}
            options={[
              { value: 'claude', title: 'Claude' },
              { value: 'codex', title: 'Codex' },
              { value: 'gemini', title: 'Gemini', disabled: true },
            ]}
          />
          <Switch
            label="Keep awake"
            description="Holds the gateway's machine awake while agents work."
            checked={live()}
            onChange={live.set}
          />
          <Switch label="Unavailable" checked={false} onChange={() => {}} disabled />
        </Section>

        <Section title="Menus and overlays">
          <View class="flex-row items-center gap-2">
            <Menu label="Agent actions" trigger={(open) => <IconButton icon="ellipsis" label="Agent actions" selected={open()} />}>
              <MenuItem label="Rename" icon="pencil" ellipsis onSelect={() => last.set('Rename')} />
              <MenuItem label="Bookmark" icon="bookmark" checked onSelect={() => last.set('Bookmark')} />
              <Submenu label="Move to" icon="folder">
                <MenuItem label="workerdeck" onSelect={() => last.set('Move to workerdeck')} />
                <MenuItem label="silkweave" onSelect={() => last.set('Move to silkweave')} />
              </Submenu>
              <MenuSeparator />
              <MenuItem label="Archive project" icon="archive" destructive ellipsis onSelect={() => last.set('Archive')} />
            </Menu>
            <Button label="Sheet" onPress={() => sheet.set(true)} />
            <Button label="Dialog" onPress={() => dialog.set(true)} />
            <Button
              label="Alert"
              onPress={async () =>
                last.set((await confirm({ title: 'Remove “WD-Review”?', action: 'Remove', destructive: true })) ? 'Removed' : 'Kept')
              }
            />
          </View>
          <Text class="text-sm text-muted-foreground">{last()}</Text>
        </Section>

        <Section title="Rows">
          <View class="overflow-hidden rounded-(--radius-lg) border border-border">
            <SectionHeader title="workerdeck" trailing={<IconButton icon="plus" label="New agent in workerdeck" size="sm" />} />
            <ListRow
              title="WD-Review"
              subtitle="Reviewing the native app"
              leading={<Icon name="bot" tone="vendor-claude" />}
              trailing={<Badge label="3" tone="primary" />}
              chevron
            />
            <Separator inset />
            <ListRow title="WorkerDeck" subtitle="Idle" leading={<Icon name="bot" tone="fg-2" />} selected chevron />
            <Separator inset />
            <ListRow title="Mobile" subtitle="Disconnected" leading={<Icon name="wifi-off" tone="fg-4" />} disabled />
          </View>
        </Section>

        <Section title="Badges, banners, progress">
          <View class="flex-row flex-wrap items-center gap-2">
            <Badge label="12" />
            <Badge label="Live" tone="primary" />
            <Badge label="Done" tone="success" />
            <Badge label="Waiting" tone="warning" />
            <Badge label="Failed" tone="danger" />
            <Spinner />
          </View>
          <View class="flex-row flex-wrap items-center gap-2">
            <Chip label="native-list" icon="git-branch" />
            <Chip label="temp" outlined faint />
            <Chip label="mini" icon="waypoints" outlined />
            <Chip label="Lead unavailable" icon="unplug" outlined faint />
          </View>
          <Banner
            tone="warning"
            title="Gateway offline"
            description="Reconnecting to mac.tail.ts.net."
            action={<Button label="Retry" size="sm" variant="outline" />}
          />
          <Banner tone="danger" title="Couldn’t send. Check the connection and try again." />
        </Section>

        <Section title="Empty">
          <View class="h-48 rounded-(--radius-lg) border border-border">
            <Empty
              icon="server"
              title="No gateways"
              description="Add the gateway your agents run on."
              action={<Button label="Add gateway" icon="plus" />}
            />
          </View>
        </Section>

        <Section title="Native view">
          <Probe text="Drawn natively" style={{ height: 44 }} />
        </Section>

        <Sheet
          open={sheet()}
          onOpenChange={sheet.set}
          title="Conversations"
          footer={<Button label="Done" variant="primary" onPress={() => sheet.set(false)} />}
        >
          <View>
            <ListRow title="Today" subtitle="12 turns" chevron onPress={() => sheet.set(false)} />
            <ListRow title="Yesterday" subtitle="40 turns" chevron onPress={() => sheet.set(false)} />
          </View>
        </Sheet>
        <Dialog
          open={dialog()}
          onOpenChange={dialog.set}
          title="New project"
          description="A project groups the agents of one folder."
          footer={
            <>
              <Button label="Cancel" testID="dialog-cancel" onPress={() => dialog.set(false)} />
              <Button label="Create" variant="primary" onPress={() => dialog.set(false)} />
            </>
          }
        >
          <Field label="Folder" value="~/projects/workerdeck" onChange={() => {}} />
        </Dialog>
      </Scroll>
    </Page>
  )
}
