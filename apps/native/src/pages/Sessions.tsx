import { Canvas, effect, keyboardFrame, List, safeArea, signal, Text, token, View, type HeaderItem, type JSX, type ListRef, type ViewRef } from 'nsh'
import { Button as BaseButton } from 'nsh/base'
import { platform } from 'os'
import { Sessions as Core, type ArchivedSection, type SessionCard, type SessionGroup } from 'wd-core'
import { nav } from '../nav'
import { gateways, sessions } from '../store'
import {
  Banner,
  Button,
  Chip,
  Empty,
  Face,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  ModelBadge,
  Hero,
  ProjectTile,
  Page,
  SearchBar,
  GlassButton,
  Spinner,
  Submenu,
  ViewerFaces,
} from '../ui'
import { wash } from '../ui/motion'
import { AgentMenu } from './AgentMenu'
import { HeadingMenu } from './HeadingMenu'
import { cardCell, cardsScrolled, carried, grabCard, LiftedCard, release, trackCard, withGap } from './CardDrag'
import { Grip, GripBar, gripTouches, letGo } from './Grip'
import { aboveHeadings, arranged, dropProject, folded, heading, HEADING, liftProject, LiftedProject, moving, padding, projectsScrolled, trackProject } from './ProjectDrag'

// A team's tree line: `stem` under a lead whose members follow, `through` beside a member with another under it,
// `end` beside the last one.
type Branch = 'stem' | 'through' | 'end' | null
type Edge = { first: boolean; last: boolean; branch: Branch }
type Item =
  | { kind: 'heading'; key: string; group: SessionGroup; spans: boolean }
  | { kind: 'archived'; key: string; section: ArchivedSection; open: boolean }
  | { kind: 'pad'; key: string; height: number }
  | ({ kind: 'card'; key: string; card: SessionCard; grip: boolean } & Edge)

// What a drag can change decides who has a grip: a member moves within its team or out of it, and an agent on its
// own joins another top-level agent of its gateway, among the cards drawn (a folded project's waiting ones too). A
// lead and a plain session have nowhere to go.
function cards(list: SessionCard[], peers: Map<string, number>): Item[] {
  return list.map((card, i): Item => {
    const free = card.actionable && !!card.agentId
    const grip = free && (card.depth > 0 || (!card.lead && (peers.get(card.hostId) ?? 0) > 1))
    const under = (list[i + 1]?.depth ?? 0) > 0
    const branch: Branch = card.depth > 0 ? (i === 0 ? null : under ? 'through' : 'end') : under ? 'stem' : null
    return { kind: 'card', key: card.key, card, grip, first: i === 0, last: i === list.length - 1, branch }
  })
}

// The Archived section at the end of the list: folded until pressed, for as long as the app runs.
const archivedOpen = signal(false)

function spansGateways() {
  const { groups, archived } = sessions()
  return new Set([...groups, ...archived].map((g) => g.hostId)).size > 1
}

// The room rows take in the list, for the pad a lifted card leaves where it hides some: each row's height as it was
// last laid out (`Row`), and for one never drawn what `Card` and the headings make of it at the default type size.
const laid = new Map<string, number>()

function tall(rows: Item[]) {
  const drawn = (item: Item) => (item.kind === 'pad' ? item.height : item.kind === 'card' ? (item.card.depth > 0 ? 52 : 64) + (item.last ? 0 : 1) : HEADING)
  return rows.reduce((sum, item) => sum + (laid.get(item.key) ?? drawn(item)), 0)
}

// A folded project is its heading alone, and under it only the agents that still need a person. Archived projects follow under their own section,
// left out while anything is lifted; their cards have no grip. A lifted project folds every project to its heading
// and takes the place it would land in; a lifted card shows in the gap of its stop, and the Archived section's room
// stays open under it, so a list scrolled to its end keeps still.
function items(): Item[] {
  const { archived } = sessions()
  const groups = arranged(sessions().groups)
  const spans = spansGateways()
  const peers = new Map<string, number>()
  for (const card of groups.flatMap((g) => (g.collapsed ? g.folded : g.cards))) {
    if (card.depth === 0 && card.agentId && card.actionable) {
      peers.set(card.hostId, (peers.get(card.hostId) ?? 0) + 1)
    }
  }
  const gripless = (list: SessionCard[]) => cards(list, peers).map((item) => (item.kind === 'card' ? { ...item, grip: false } : item))
  const shown = (group: SessionGroup) => (folded() ? [] : withGap(group.key, group.collapsed ? group.folded : group.cards))
  const drawn = (group: SessionGroup, grips: boolean): Item[] => [
    { kind: 'heading', key: `h:${group.key}`, group, spans },
    ...(grips ? cards(shown(group), peers) : gripless(shown(group))),
  ]
  const active = groups.flatMap((group) => drawn(group, true))
  const pad = padding()
  if (pad) {
    return [{ kind: 'pad', key: 'pad:above', height: pad.above }, ...active, { kind: 'pad', key: 'pad:below', height: pad.below }]
  }
  if (archived.length === 0) {
    return active
  }
  // Closed, the section reads as a folded project does: what its agents do, and the ones that need a person.
  const open = archivedOpen()
  const section = sessions().archivedSection
  const rest: Item[] = [
    { kind: 'archived', key: 'archived', section, open },
    ...(open ? archived.flatMap((group) => drawn(group, false)) : gripless(section.waiting)),
  ]
  return carried() === null ? [...active, ...rest] : [...active, { kind: 'pad', key: 'pad:archived', height: tall(rest) }]
}

function open(card: SessionCard) {
  if (!card.actionable) {
    return
  }
  Core.markSeen(card.hostId, card.sessionId)
  nav.push({ name: 'session', hostId: card.hostId, sessionId: card.sessionId, title: card.title })
}

// Nothing here for the reader right now: the face greys out so the cards that want attention stand out.
function quiet(card: SessionCard) {
  return !card.needsYou && card.unseen === 0 && (card.state === 'idle' || card.state === 'ended')
}

// While the line itself says it waits on you, the reasons and the count give way to it.
function Trailing(props: { card: SessionCard }) {
  return (
    <>
      <If when={props.card.detailTone !== 'attention'}>
        <Counts card={props.card} />
      </If>
      <If when={props.card.fresh}>
        <Icon name="sparkle" size="xs" tone={props.card.contextStrong ? 'foreground' : 'fg-4'} />
      </If>
    </>
  )
}

function Counts(props: { card: SessionCard }) {
  return (
    <If
      when={props.card.reasons.length > 0}
      else={
        <If when={props.card.unseen > 0 && props.card.state !== 'working'}>
          <View class="h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5">
            <Text class="text-xs font-semibold tabular-nums text-primary-foreground">
              {props.card.unseen > 99 ? '99+' : String(props.card.unseen)}
            </Text>
          </View>
        </If>
      }
    >
      <View class="flex-row gap-1">
        <Each of={props.card.reasons} key={(r) => r.label}>
          {(reason) => (
            <View class={`h-5 items-center justify-center rounded-full px-2 ${reason().danger ? 'bg-danger-bg' : 'bg-warning-bg'}`}>
              <Text class={`text-[11px] font-semibold ${reason().danger ? (props.card.contextStrong ? 'text-context-danger' : 'text-danger') : props.card.contextStrong ? 'text-context-warning' : 'text-warning'}`}>{reason().label}</Text>
            </View>
          )}
        </Each>
      </View>
    </If>
  )
}

function Tray(props: { card: SessionCard }) {
  return (
    <View class="flex-row items-center gap-1.5">
      <View class="flex-row">
        <Each of={props.card.tray} key={(m) => m.key}>
          {(member, index) => (
            <View class={`size-[18px] items-center justify-center rounded-full bg-card ${index() > 0 ? '-ms-1' : ''}`}>
              <If when={member().face}>{(face) => <Face face={face()} size={16} />}</If>
            </View>
          )}
        </Each>
      </View>
      <If when={props.card.trayOverflow > 0}>
        <Text class={`text-xs font-medium ${props.card.contextStrong ? 'text-context-detail' : 'text-fg-3'}`}>+{props.card.trayOverflow}</Text>
      </If>
    </View>
  )
}

const TONES: Record<string, string> = { attention: 'text-warning', working: 'text-fg-3', label: 'text-fg-3' }

// The markers after the model badge, in master's order: worktree, temp, the paired gateway it runs on, an away lead.
function Chips(props: { card: SessionCard }) {
  return (
    <>
      <If when={props.card.worktree}>{(name) => <Chip strong={props.card.contextStrong} label={name()} icon="git-branch" testID="chip-worktree" />}</If>
      <If when={props.card.temporary}>
        <Chip strong={props.card.contextStrong} label="temp" outlined faint testID="chip-temp" />
      </If>
      <If when={props.card.remoteGateway}>
        {(gateway) => <Chip strong={props.card.contextStrong} label={gateway()} icon={props.card.remoteStatus ? 'unplug' : 'waypoints'} outlined testID="chip-gateway" />}
      </If>
      <If when={props.card.leadGateway}>
        <Chip strong={props.card.contextStrong} label="Lead unavailable" icon="unplug" outlined faint testID="chip-away-lead" />
      </If>
    </>
  )
}

function Detail(props: { card: SessionCard }) {
  const tone = () => {
    if (props.card.contextStrong) {
      return props.card.detailTone === 'attention' ? 'text-context-warning' : 'text-context-detail'
    }
    return TONES[props.card.detailTone] ?? 'text-fg-4'
  }
  return (
    <If
      when={props.card.remoteStatus}
      else={<Text class={`line-clamp-1 text-sm ${tone()}`}>{props.card.detail}</Text>}
    >
      {(status) => <Text class={`line-clamp-1 text-sm ${props.card.contextStrong ? 'text-context-detail' : 'text-fg-4'}`}>{status()}</Text>}
    </If>
  )
}

// A card on a paired gateway is drawn but never opened or acted on: no press, no menu.
function Actions(props: { card: SessionCard; plain?: boolean; children: JSX.Element }) {
  return (
    <If when={props.card.actionable && !props.plain} else={props.children}>
      <AgentMenu card={props.card} onOpen={() => open(props.card)}>
        {props.children}
      </AgentMenu>
    </If>
  )
}

function remoteLabel(card: SessionCard) {
  return card.remoteGateway ? `on ${card.remoteGateway}` : ''
}

// The elbow VS Code and the web draw (`TeamBlock`): a 2pt trunk under the lead face's leading third, from that face's
// bottom edge to the last member's middle, and a stub from it to each member's face.
function Rail(props: { branch: Branch; testID: string }) {
  const line = (on: boolean) => `flex-1 ${on ? 'bg-border-strong' : ''}`
  return (
    <View class="absolute inset-y-0 start-8 w-4" style={{ pointerEvents: 'none' }} testID={props.testID}>
      <View class="absolute inset-y-0 start-0 w-0.5">
        <View class={line(props.branch !== 'stem')} />
        <View class="flex-1">
          <If when={props.branch === 'stem'}>
            <View class="h-5" />
          </If>
          <View class={line(props.branch !== 'end')} testID={`${props.testID}-down`} />
        </View>
        <If when={props.branch === 'stem'}>
          <View class="h-px bg-border-strong" />
        </If>
      </View>
      <If when={props.branch !== 'stem'}>
        <View class="absolute inset-0 justify-center">
          <View class="h-0.5 bg-border-strong" />
        </View>
      </If>
    </View>
  )
}

function ContextArrow(props: { tone: string; percent: number; track?: boolean }) {
  return (
    <Canvas
      accessibilityElementsHidden
      testID={props.track ? 'context-track' : `context-${props.tone}`}
      class="absolute start-0 top-0 h-full"
      style={{ width: `${props.percent}%` }}
      draw={(cx, { width: edge, height }) => {
        cx.fillStyle = token(props.tone === 'amber' ? 'context-amber' : props.tone === 'coral' ? 'context-coral' : 'context-neutral')
        cx.globalAlpha = props.track ? 0.09 : 0.2
        const tip = props.percent === 100 ? 0 : Math.min(edge, height / 4)
        cx.beginPath()
        cx.moveTo(0, 0)
        cx.lineTo(edge - tip, 0)
        cx.lineTo(edge, height / 2)
        cx.lineTo(edge - tip, height)
        cx.lineTo(0, height)
        cx.closePath()
        cx.fill()
      }}
    />
  )
}

// `lifted`: the card drawn over the list at the finger, with `note` in place of its detail; the one in the list is
// then its gap, which keeps its place on the team's rail.
function Card(props: {
  card: SessionCard
  first: boolean
  last: boolean
  grip: boolean
  onGrab: Grab
  branch?: Branch
  lifted?: boolean
  note?: string | null
}) {
  const member = () => props.card.depth > 0
  const corners = () => `${props.first ? 'rounded-t-2xl' : ''} ${props.last ? 'rounded-b-2xl' : ''}`
  const around = signal<ViewRef>()
  if (!props.lifted) {
    cardCell({ ref: around, key: () => props.card.key })
  }
  const gap = () => !props.lifted && carried()?.card.key === props.card.key
  const label = () =>
    [
      props.card.title,
      props.card.modelLabel,
      props.card.contextPercent == null ? '' : `${props.card.contextPercent}% context`,
      props.card.worktree ? `worktree ${props.card.worktree}` : '',
      props.card.temporary ? 'temporary' : '',
      remoteLabel(props.card),
      props.card.remoteStatus ?? (props.card.detail.startsWith(`${props.card.stateLabel} · `) ? null : props.card.stateLabel),
      props.card.detail === props.card.stateLabel ? null : props.card.detail,
    ]
      .filter(Boolean)
      .join(', ')
  return (
    <View ref={around} class="px-2">
      <View class={`-mx-2 px-2 ${gap() ? 'opacity-0' : ''}`}>
        <Actions card={props.card} plain={props.lifted}>
          <BaseButton
            onPress={() => open(props.card)}
            disabled={!props.card.actionable}
            accessibilityLabel={label()}
            testID={`card-${props.card.key}`}
            class={`flex-row items-center gap-3 bg-card pe-4 active:bg-row-hover ${wash} ${corners()} ${member() ? 'min-h-[52px] ps-10' : 'min-h-16 ps-3.5'} ${props.card.needsYou ? 'bg-warning-bg' : ''} ${props.lifted ? 'shadow-lg' : ''}`}
          >
            <If when={props.card.contextFill}>
              {(tone) => (
                <View
                  class={`absolute inset-0 overflow-hidden ${corners()}`}
                  style={{ pointerEvents: 'none' }}
                >
                  <If when={props.card.contextMarker}>
                    {(marker) => <ContextArrow tone={tone()} percent={marker()} track />}
                  </If>
                  <ContextArrow tone={tone()} percent={props.card.contextPercent ?? 0} />
                </View>
              )}
            </If>
            <View class={`z-10 items-center justify-center ${member() ? 'size-7' : 'size-10'}`}>
              <If
                when={props.card.face}
                else={<View class={`size-2.5 rounded-full ${props.card.contextStrong ? 'bg-fg-2' : 'bg-fg-4'}`} />}
              >
                {(face) => <Face face={face()} size={member() ? 28 : 40} quiet={quiet(props.card)} />}
              </If>
            </View>
            <View class={`min-w-0 flex-1 gap-0.5 py-2.5 ${!props.card.contextStrong && (props.card.asleep || props.card.remoteStatus) ? 'opacity-60' : ''}`}>
              <View class="flex-row items-center gap-2">
                <Text
                  class={`line-clamp-1 shrink font-semibold ${member() ? 'text-[15px]' : 'text-base'} ${
                    props.card.agent && !props.card.contextStrong ? 'text-fg-name' : 'text-foreground'
                  }`}
                >
                  {props.card.title}
                </Text>
                <If when={props.card.modelLetter}>
                  {(letter) => (
                    <ModelBadge
                      mark={props.card.mark}
                      letter={letter()}
                      version={props.card.modelVersion}
                      label={props.card.modelLabel}
                      strong={props.card.contextStrong}
                      tinted={props.card.markTinted}
                    />
                  )}
                </If>
                <Chips card={props.card} />
                <If when={!props.card.remoteStatus}>
                  <ViewerFaces strong={props.card.contextStrong} viewers={props.card.viewers} more={props.card.viewersMore} hostId={props.card.hostId} />
                </If>
                <If when={props.card.pinned}>
                  <Icon name="pin" size="sm" tone={props.card.contextStrong ? 'foreground' : 'fg-4'} />
                </If>
                <View class="flex-1" />
                <Trailing card={props.card} />
              </View>
              <If
                when={props.card.lead && props.card.tray.length > 0}
                else={
                  <If when={props.note} else={<Detail card={props.card} />}>
                    {(note) => (
                      <Text class={`line-clamp-1 text-sm ${props.card.contextStrong ? 'text-context-warning' : 'text-warning'}`} testID="card-lifted-note">
                        {note()}
                      </Text>
                    )}
                  </If>
                }
              >
                <View class="flex-row items-center gap-2">
                  <Tray card={props.card} />
                  <Text class={`line-clamp-1 flex-1 text-sm ${props.card.contextStrong ? 'text-context-detail' : 'text-fg-3'}`}>{props.card.teamSummary ?? ''}</Text>
                </View>
              </If>
            </View>
            <If when={props.card.lead && props.card.members > 0}>
              <BaseButton
                onPress={() => Core.toggleTeam(props.card.hostId, props.card.sessionId)}
                accessibilityLabel={props.card.teamExpanded ? 'Show only active team members' : 'Show the whole team'}
                hitSlop={8}
                class="size-7 items-center justify-center"
              >
                <Icon name={props.card.teamExpanded ? 'chevron-down' : 'chevron-right'} size="sm" tone={props.card.contextStrong ? 'foreground' : 'fg-4'} />
              </BaseButton>
            </If>
          </BaseButton>
        </Actions>
        <If when={!props.last}>
          <View class={`h-px bg-card ${member() ? 'ps-[86px]' : 'ps-[68px]'}`}>
            <View class="h-px bg-border" />
          </View>
        </If>
        <If when={props.grip && !props.lifted}>
          <Grip label={`Move ${props.card.title}`} testID={`move-${props.card.title}`} row={props.card.key} onGrab={(y) => props.onGrab(props.card, y)} />
        </If>
        <If when={props.lifted}>
          <View class="absolute inset-x-2 inset-y-0 rounded-2xl border border-border-strong" style={{ pointerEvents: 'none' }} />
          <View class="absolute inset-y-0 start-0 w-5 items-center justify-center">
            <GripBar />
          </View>
        </If>
      </View>
      <If when={props.lifted ? null : props.branch}>{(branch) => <Rail branch={branch()} testID={`rail-${props.card.title}`} />}</If>
    </View>
  )
}

// Grabbed by its grip, a heading lifts to be moved among the projects (`ProjectDrag`); the list tells it where its frame is.
type Lift = (group: SessionGroup, y: number) => void
// A card grabbed by its grip lifts to change its team or its place in it (`CardDrag`).
type Grab = (card: SessionCard, y: number) => void

// `lifted`: the heading drawn over the list at the finger; the one in the list is then its gap.
function Heading(props: { group: SessionGroup; spans: boolean; onLift: Lift; lifted?: boolean }) {
  const add = () => {
    const { hostId, cwd } = props.group
    if (hostId && cwd) {
      nav.push({ name: 'new-agent', hostId, cwd, project: props.group.label })
    }
  }
  const around = signal<ViewRef>()
  if (!props.lifted) {
    heading({ ref: around, key: () => props.group.key })
  }
  const gap = () => !props.lifted && moving()?.key === props.group.key
  return (
    <View ref={around} class={`flex-row items-center pe-2 ${gap() ? 'opacity-0' : ''}`} style={{ height: HEADING }}>
      <HeadingMenu group={props.group}>
        <BaseButton
          onPress={() => Core.toggleGroup(props.group.key)}
          accessibilityLabel={`${props.group.label}, ${props.group.collapsed ? 'folded' : 'unfolded'}`}
          role="header"
          class="flex-1 flex-row items-center gap-2.5 pb-2 pe-1 ps-5 pt-6"
        >
          <ProjectTile group={props.group} />
          <Text class="line-clamp-1 shrink text-[15px] font-semibold text-foreground">{props.group.label}</Text>
          <If when={props.group.collapsed ? props.group.foldSummary : null}>
            {(summary) => (
              <View class="min-w-0 shrink flex-row items-center gap-1">
                <If when={props.group.foldAttention}>
                  <Icon name="circle-alert" size="xs" tone="warning" />
                </If>
                <Text class={`line-clamp-1 shrink text-xs ${props.group.foldAttention ? 'text-warning' : 'text-fg-3'}`} testID="fold-summary">
                  {summary()}
                </Text>
              </View>
            )}
          </If>
          <If when={props.spans ? props.group.gateway : null}>
            {(gateway) => (
              <View class="h-5 justify-center rounded-md border border-border px-1.5">
                <Text class="line-clamp-1 text-[11px] font-medium text-fg-3">{gateway()}</Text>
              </View>
            )}
          </If>
          <View class="flex-1" />
          <If when={props.group.working > 0}>
            <View class="flex-row items-center gap-1">
              <Spinner tone="primary" size="sm" />
              <Text class="text-xs font-medium tabular-nums text-fg-3">{String(props.group.working)}</Text>
            </View>
          </If>
          <Icon name={props.group.collapsed ? 'chevron-right' : 'chevron-down'} size="sm" tone="fg-4" />
        </BaseButton>
      </HeadingMenu>
      <If when={props.group.reorderable && !props.lifted}>
        <Grip label={`Move ${props.group.label}`} testID={`grip-${props.group.label}`} row={props.group.key} bar="mt-4" onGrab={(y) => props.onLift(props.group, y)} />
      </If>
      <If when={props.lifted}>
        <View class="absolute inset-y-0 start-0 w-5 items-center justify-center">
          <GripBar class="mt-4" />
        </View>
      </If>
      <If when={props.group.hostId && props.group.cwd && !props.group.missing && !props.group.archived}>
        <View class="pt-4">
          <IconButton icon="plus" label={`New agent in ${props.group.label}`} onPress={add} testID="heading-add" />
        </View>
      </If>
    </View>
  )
}

// The section the archived projects fold under, drawn as a project heading is.
function ArchivedHeading(props: { section: ArchivedSection; open: boolean }) {
  const count = () => props.section.projects
  const fold = () => (props.open ? null : props.section.foldSummary)
  const warn = () => props.section.attention > 0
  return (
    <View class="flex-row items-center pe-2" style={{ height: HEADING }}>
      <BaseButton
        onPress={() => archivedOpen.set(!props.open)}
        accessibilityLabel={`Archived, ${count()} ${count() === 1 ? 'project' : 'projects'}, ${props.open ? 'unfolded' : 'folded'}`}
        role="header"
        class="flex-1 flex-row items-center gap-2.5 pb-2 pe-1 ps-5 pt-6"
        testID="archived-section"
      >
        <View class="size-6 items-center justify-center">
          <Icon name="archive" size="sm" tone="fg-3" />
        </View>
        <Text class="line-clamp-1 shrink text-[15px] font-semibold text-fg-2">Archived</Text>
        <Text class="text-xs tabular-nums text-fg-3">{String(count())}</Text>
        <If when={fold()}>
          {(summary) => (
            <View class="min-w-0 shrink flex-row items-center gap-1">
              <If when={warn()}>
                <Icon name="circle-alert" size="xs" tone="warning" />
              </If>
              <Text class={`line-clamp-1 shrink text-xs ${warn() ? 'text-warning' : 'text-fg-3'}`} testID="archived-summary">
                {summary()}
              </Text>
            </View>
          )}
        </If>
        <View class="flex-1" />
        <Icon name={props.open ? 'chevron-down' : 'chevron-right'} size="sm" tone="fg-4" />
      </BaseButton>
    </View>
  )
}

// A recycled cell: read `item()` inside bindings only, so the cell follows the item it shows.
function Row(props: { item: () => Item; onLift: Lift; onGrab: Grab }) {
  const heading = () => {
    const it = props.item()
    return it.kind === 'heading' ? it : null
  }
  const card = () => {
    const it = props.item()
    return it.kind === 'card' ? it : null
  }
  const section = () => {
    const it = props.item()
    return it.kind === 'archived' ? it : null
  }
  const pad = () => {
    const it = props.item()
    return it.kind === 'pad' ? it : null
  }
  let height = 0
  effect(() => {
    const key = props.item().key
    if (height > 0) {
      laid.set(key, height)
    }
  })
  return (
    <View
      onLayout={(e) => {
        height = e.bounds.size.height
        laid.set(props.item().key, height)
      }}
    >
      <If
        when={heading()}
        else={
          <If
            when={card()}
            else={
              <If when={section()} else={<If when={pad()}>{(p) => <View style={{ height: p().height }} />}</If>}>
                {(a) => <ArchivedHeading section={a().section} open={a().open} />}
              </If>
            }
          >
            {(c) => <Card card={c().card} first={c().first} last={c().last} grip={c().grip} branch={c().branch} onGrab={props.onGrab} />}
          </If>
        }
      >
        {(h) => <Heading group={h().group} spans={h().spans} onLift={props.onLift} />}
      </If>
    </View>
  )
}

function summary() {
  const groups = [...sessions().groups, ...sessions().archived]
  const count = groups.reduce((n, g) => n + g.sessions, 0)
  const working = groups.reduce((n, g) => n + g.working, 0)
  const attention = groups.reduce((n, g) => n + g.attention, 0)
  return [
    `${count} ${count === 1 ? 'agent' : 'agents'}`,
    attention > 0 ? `${attention} need${attention === 1 ? 's' : ''} you` : '',
    working > 0 ? `${working} working` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

function Probes() {
  const around = signal<ViewRef>()
  aboveHeadings(around)
  return (
    <View ref={around} class="gap-2 px-4 pt-2">
      <View class="-mx-4">
        <Hero title="Agents" subtitle={summary()} />
      </View>
      <Each of={sessions().probes.filter((p) => p.error)} key={(p) => p.id}>
        {(probe) => (
          <Banner
            tone="warning"
            title={`${probe().name} does not answer`}
            description={probe().error ?? undefined}
            action={<Button label="Edit" size="sm" variant="ghost" onPress={() => nav.push({ name: 'gateway', id: probe().id })} />}
          />
        )}
      </Each>
    </View>
  )
}

function addGateway() {
  nav.push({ name: 'gateway', id: null })
}

function newProject() {
  nav.push({ name: 'new-project' })
}

const STATES: [string, string][] = [
  ['attention', 'Needs you'],
  ['working', 'Working'],
  ['idle', 'Idle'],
  ['ended', 'Ended'],
]
const SORTS: [string, string][] = [
  ['recent', 'Recent'],
  ['name', 'Name'],
  ['state', 'State'],
]

// The filter menu as iOS bar-button menu items: inline sections of checkable rows.
function filterItems(): HeaderItem[] {
  const f = sessions().filter
  return [
    {
      key: 'filter',
      symbol: f.engaged ? 'line.3.horizontal.decrease.circle.fill' : 'line.3.horizontal.decrease.circle',
      label: 'Filter',
      menu: [
        {
          label: 'State',
          inline: true,
          submenu: STATES.map(([value, label]) => ({
            label,
            checked: f.states.includes(value),
            onSelect: () => Core.toggleState(value),
          })),
        },
        f.gateways.length > 1 && {
          label: 'Gateway',
          symbol: 'server.rack',
          submenu: f.gateways.map((g) => ({ label: g.label, checked: g.selected, onSelect: () => Core.toggleFacet('gateway', g.value) })),
        },
        f.projects.length > 1 && {
          label: 'Project',
          symbol: 'folder',
          submenu: f.projects.map((p) => ({ label: p.label, checked: p.selected, onSelect: () => Core.toggleFacet('project', p.value) })),
        },
        {
          label: 'Sort by',
          symbol: 'arrow.up.arrow.down',
          submenu: SORTS.map(([value, label]) => ({ label, checked: f.sortBy === value, onSelect: () => Core.sortBy(value) })),
        },
        f.engaged && { label: 'Clear filters', symbol: 'xmark.circle', onSelect: () => Core.clearFilters() },
      ].filter(Boolean) as NonNullable<HeaderItem['menu']>,
    },
  ]
}

const LEADING: HeaderItem[] = [
  {
    key: 'more',
    symbol: 'server.rack',
    label: 'Gateways',
    menu: [
      { label: 'Gateways', symbol: 'server.rack', onSelect: () => nav.push({ name: 'gateways' }) },
      { label: 'Add gateway', symbol: 'plus', onSelect: addGateway },
      { label: 'Gallery', symbol: 'sparkles', onSelect: () => nav.push({ name: 'gallery' }) },
    ],
  },
]

function FilterMenu() {
  const f = () => sessions().filter
  return (
    <Menu label="Filter" trigger={(open) => <IconButton icon="list-filter" label="Filter" selected={open() || f().engaged} />}>
      <Each of={STATES} key={([value]) => value}>
        {(entry) => <MenuItem label={entry()[1]} checked={f().states.includes(entry()[0])} onSelect={() => Core.toggleState(entry()[0])} />}
      </Each>
      <MenuSeparator />
      <Submenu label="Sort by">
        <Each of={SORTS} key={([value]) => value}>
          {(entry) => <MenuItem label={entry()[1]} checked={f().sortBy === entry()[0]} onSelect={() => Core.sortBy(entry()[0])} />}
        </Each>
      </Submenu>
      <If when={f().engaged}>
        <MenuItem label="Clear filters" icon="x" onSelect={() => Core.clearFilters()} />
      </If>
    </Menu>
  )
}

function MoreMenu() {
  return (
    <Menu label="More" trigger={(open) => <IconButton icon="server" label="More" selected={open()} testID="more" />}>
      <MenuItem label="Gateways" icon="server" onSelect={() => nav.push({ name: 'gateways' })} />
      <MenuItem label="Add gateway" icon="plus" onSelect={addGateway} />
      <MenuItem label="Gallery" icon="sparkles" onSelect={() => nav.push({ name: 'gallery' })} />
    </Menu>
  )
}

// Every saved gateway's agents, grouped by project as the core's session list orders them.
export function Sessions() {
  const refreshing = signal(false)
  const query = signal('')
  const refresh = () => {
    refreshing.set(true)
    Core.refresh()
    setTimeout(() => refreshing.set(false), 600)
  }
  const search = (text: string) => {
    query.set(text)
    Core.search(text)
  }
  const ios = platform() === 'ios'
  const around = signal<ViewRef>()
  const list = signal<ListRef>()
  const onLift: Lift = (group, y) => void (carried() === null && liftProject(group, y, around(), list))
  const onGrab: Grab = (card, y) => void (moving() === null && grabCard(card, y, around(), list))
  // The projects unfold around the heading that was let go: it stays where the finger left it.
  const land = (commit: boolean) => {
    const dropped = dropProject(commit)
    if (dropped) {
      setTimeout(() => {
        const index = items().findIndex((item) => item.key === `h:${dropped.key}`)
        if (index >= 0) {
          list()?.scrollToIndex({ index, viewOffset: dropped.at, animated: false })
        }
      }, 0)
    }
  }
  const touches = gripTouches({
    move: (y) => (trackProject(y), trackCard(y)),
    done: (commit) => (land(commit), release(commit)),
  })
  effect(() => letGo)
  return (
    <Page
      title="Agents"
      hero
      items={ios ? filterItems() : undefined}
      leadingItems={ios ? LEADING : undefined}
      actions={<FilterMenu />}
      leading={<MoreMenu />}
    >
      <If
        when={gateways()?.length !== 0}
        else={
          <Empty
            icon="server"
            title="No gateways"
            description="Add a gateway to see its agents."
            action={<Button label="Add gateway" variant="primary" icon="plus" onPress={addGateway} />}
          />
        }
      >
        <If
          when={gateways() && sessions().loaded}
          else={
            <View class="flex-1 items-center justify-center">
              <Spinner size="lg" />
            </View>
          }
        >
          <View
            ref={around}
            class="flex-1"
            {...touches}
          >
            <List
              ref={list}
              onScroll={(e) => (projectsScrolled(e), cardsScrolled(e))}
              each={items()}
              keyExtractor={(item) => item.key}
              estimatedItemSize={64}
              refreshing={refreshing()}
              onRefresh={refresh}
              header={<Probes />}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
              empty={
                <Empty
                  icon={query() ? 'search' : 'bot'}
                  title={query() ? 'No matches' : 'No agents'}
                  description={query() ? `Nothing matches "${query()}".` : 'Agents you create on a gateway show here.'}
                />
              }
              class="flex-1"
              contentClass="pb-[calc(env(safe-area-inset-bottom)+64px)]"
              testID="sessions"
            >
              {(item) => <Row item={item} onLift={onLift} onGrab={onGrab} />}
            </List>
            <LiftedProject>{(group) => <Heading group={group} spans={spansGateways()} onLift={() => {}} lifted />}</LiftedProject>
            <LiftedCard>{(card, refusal) => <Card card={card} first last grip onGrab={() => {}} lifted note={refusal} />}</LiftedCard>
            {/* Docked as the session composer is: in the home indicator's band, which the keyboard's height already spans. */}
            <View
              class="absolute inset-x-0 bottom-0 flex-row items-center gap-3 px-4"
              style={{
                pointerEvents: 'box-none',
                paddingBottom: keyboardFrame().height > 0 ? 8 : Math.max(safeArea().bottom - 14, 8),
                marginBottom: 'env(keyboard-inset-height)',
              }}
            >
              <SearchBar value={query()} onChange={search} placeholder="Search agents" testID="search" />
              <GlassButton icon="folder-plus" label="New project" onPress={newProject} testID="new-project" />
            </View>
          </View>
        </If>
      </If>
    </Page>
  )
}
