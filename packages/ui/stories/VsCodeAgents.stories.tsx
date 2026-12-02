import { useState } from 'react'
import type { ReactNode } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FolderPlus,
  ListFilter,
  Plus,
  Search,
  Blocks,
  Files,
  GitBranch,
  TextSearch,
  Trash2,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { DEFAULT_VIEW_CONFIG, addCustomGroup, rollFace, sessionKey } from '@workerdeck/protocol'
import type { CustomGroup, FaceSwatch, SessionRow, ViewConfig } from '@workerdeck/protocol'
import { SessionBrowser } from '../src/components/agent/SessionBrowser.tsx'
import { HeadingAction } from '../src/components/agent/SessionGroups.tsx'
import { MenuItem, MenuSeparator } from '../src/components/ui/Menu.tsx'
import { cn } from '../src/lib/utils.ts'
import { makeRow } from './session-fixtures.ts'

// The VS Code Agents view with Archived Agents below it, drawn in a workbench frame; archiving lives in the story.

const meta: Meta = { title: 'VS Code/Agents view' }
export default meta

type Story = StoryObj

const MINUTE = 60_000

type Seed = {
  id: string
  name: string
  title: string
  swatch: FaceSwatch
  lead?: string
  leads?: true
  order?: number
  extra?: Record<string, unknown>
  unseen?: number
}

function seedRow({ id, name, title, swatch, lead, leads, order, extra, unseen }: Seed): SessionRow {
  const agent = { id, name, face: rollFace(id, swatch), ...(leads ? { leads } : {}), ...(lead ? { lead, team: lead, order } : {}) }
  return makeRow({ id, title, status: 'idle', agent, ...extra } as never, unseen)
}

const FLEET: SessionRow[] = [
  seedRow({ id: 'wd-lead', name: 'WD-Lead', title: 'Agents only, 4.9 release', swatch: 'blue', leads: true, extra: { status: 'running' } }),
  seedRow({ id: 'wd-review', name: 'WD-Review', title: 'Review agents-only diff', swatch: 'indigo', lead: 'wd-lead', order: 0 }),
  seedRow({
    id: 'wd-ios',
    name: 'WD-iOS',
    title: 'iOS UI tests',
    swatch: 'violet',
    lead: 'wd-lead',
    order: 1,
    extra: { engineAsleep: true },
  }),
  seedRow({
    id: 'wd-neon',
    name: 'WD-Neon',
    title: 'Gemini Auto mode probe',
    swatch: 'teal',
    extra: { engine: 'gemini', model: 'gemini-3.8-flash', engineAsleep: true },
  }),
  seedRow({ id: 'swp-lead', name: 'SWP-Lead', title: 'Prompt cache rollout', swatch: 'coral', leads: true, unseen: 3 }),
  seedRow({ id: 'swp-docs', name: 'SWP-Docs', title: 'Changelog draft', swatch: 'rose', lead: 'swp-lead', order: 0 }),
  seedRow({
    id: 'sh-review',
    name: 'SH-Review',
    title: 'Codex meter check',
    swatch: 'amber',
    extra: { engine: 'codex', model: 'gpt-6-sol' },
  }),
  seedRow({
    id: 'box',
    name: 'Box',
    title: 'Team box backups',
    swatch: 'olive',
    extra: { lastActivityAt: Date.now() - 3 * 24 * 60 * MINUTE },
  }),
  seedRow({
    id: 'zigby',
    name: 'Zigby',
    title: 'Onboarding flow',
    swatch: 'green',
    extra: { lastActivityAt: Date.now() - 9 * 24 * 60 * MINUTE },
  }),
  seedRow({
    id: 'magwin',
    name: 'MAGWIN',
    title: 'Windows build host',
    swatch: 'steel',
    extra: { lastActivityAt: Date.now() - 20 * 24 * 60 * MINUTE },
  }),
  seedRow({
    id: 'grid',
    name: 'Grid',
    title: 'Grid layout exploration',
    swatch: 'mint',
    leads: true,
    extra: { lastActivityAt: Date.now() - 30 * 24 * 60 * MINUTE },
  }),
  seedRow({ id: 'grid-css', name: 'Grid-CSS', title: 'Container queries spike', swatch: 'copper', lead: 'grid', order: 0 }),
]

const GROUPS: CustomGroup[] = [
  { id: 'focus', name: 'Focus', members: ['local:wd-lead', 'local:swp-lead'], color: 'blue' },
  { id: 'wd', name: 'WorkerDeck', members: ['local:wd-neon', 'local:sh-review'], color: 'violet' },
  { id: 'infra', name: 'Infra', members: ['local:box', 'local:magwin', 'local:zigby'], color: 'olive' },
  { id: 'spikes', name: 'Spikes', members: ['local:grid'], color: 'mint' },
]

const SHELVED = ['local:zigby', 'local:magwin', 'local:grid']

function leadKey(row: SessionRow): string {
  const lead = row.info.agent?.lead
  return lead ? `${row.hostId}:${lead}` : sessionKey(row)
}

function isLeadOrSolo(row: SessionRow): boolean {
  return !row.info.agent?.lead
}

function splitShelf(rows: SessionRow[], shelved: ReadonlySet<string>) {
  const active = rows.filter((row) => !shelved.has(leadKey(row)))
  const resting = rows.filter((row) => shelved.has(leadKey(row)))
  return { active, resting }
}

function useShelf(initial: string[] = SHELVED) {
  const [shelved, setShelved] = useState(() => new Set(initial))
  const toggle = (row: SessionRow) =>
    setShelved((held) => {
      const next = new Set(held)
      const key = leadKey(row)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })
  return { shelved, toggle }
}

function useConfig(initial: Partial<ViewConfig>) {
  return useState<ViewConfig>({ ...DEFAULT_VIEW_CONFIG, scoped: false, groupBy: 'custom', customGroups: GROUPS, ...initial })
}

function withNewGroup(config: ViewConfig): ViewConfig {
  return { ...config, groupBy: 'custom', customGroups: addCustomGroup(config.customGroups ?? [], 'New group') }
}

function menu(row: SessionRow, shelved: boolean, toggle: (row: SessionRow) => void) {
  return (
    <>
      <MenuItem>Rename agent</MenuItem>
      <MenuItem>Set status</MenuItem>
      <MenuSeparator />
      <MenuItem>New conversation</MenuItem>
      <MenuItem>Sleep</MenuItem>
      {isLeadOrSolo(row) ? (
        <>
          <MenuSeparator />
          <MenuItem onClick={() => toggle(row)}>
            {shelved ? <ArchiveRestore className="size-3.5" /> : <Archive className="size-3.5" />}
            {shelved ? 'Restore' : row.members?.length || row.info.agent?.leads ? 'Move team to Archived' : 'Move to Archived'}
          </MenuItem>
        </>
      ) : null}
      <MenuSeparator />
      <MenuItem destructive>Delete agent…</MenuItem>
    </>
  )
}

function Browser({
  rows,
  config,
  onConfigChange,
  ...props
}: Partial<React.ComponentProps<typeof SessionBrowser>> & {
  rows: SessionRow[]
  config: ViewConfig
  onConfigChange: (config: ViewConfig) => void
}) {
  const [activeId, setActiveId] = useState('wd-lead')
  const present = new Set(rows.map(sessionKey))
  const all = config.customGroups ?? []
  const shown = all.filter((group) => group.members.length === 0 || group.members.some((key) => present.has(key)))
  const resting = all.filter((group) => !shown.includes(group))
  return (
    <SessionBrowser
      rows={rows}
      config={{ ...config, customGroups: shown }}
      onConfigChange={(next) => onConfigChange({ ...next, customGroups: [...(next.customGroups ?? []), ...resting] })}
      activeId={activeId}
      onSelect={(row) => setActiveId(row.info.id)}
      onRenameAgent={() => {}}
      showControls={false}
      showSearch={false}
      showSubset={false}
      showTime={false}
      {...props}
    />
  )
}

// The VS Code workbench around the Agents webview: Dark Modern's colours, the ui tokens mapped the way
// `apps/vscode/webview/styles.css` maps them, and the view's native title bar. Lucide stands in for codicons.
const PANE_CSS = `
.vsc-pane {
  --vscode-font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  --vscode-foreground: #cccccc;
  --vscode-descriptionForeground: #9d9d9d;
  --vscode-icon-foreground: #cccccc;
  --vscode-focusBorder: #0078d4;
  --vscode-sideBar-background: #181818;
  --vscode-sideBarSectionHeader-border: #2b2b2b;
  --vscode-list-activeSelectionBackground: #04395e;
  --vscode-list-inactiveSelectionBackground: #37373d;
  --vscode-list-hoverBackground: #2a2d2e;
  --vscode-toolbar-hoverBackground: rgba(90, 93, 94, 0.31);
  --vscode-toolbar-activeBackground: rgba(99, 102, 103, 0.31);
  --cw-font-sans: var(--vscode-font-family);
  --sidebar: var(--vscode-sideBar-background);
  --bg: var(--vscode-sideBar-background);
  --bg-surface: #202020;
  --border: #2b2b2b;
  --border-light: #313131;
  --fg-1: var(--vscode-foreground);
  --fg-2: var(--vscode-foreground);
  --fg-3: var(--vscode-descriptionForeground);
  --fg-4: var(--vscode-descriptionForeground);
  --accent: #4daafc;
  --accent-fg: #ffffff;
  --accent-bg: var(--vscode-list-activeSelectionBackground);
  --row-hover: var(--vscode-list-hoverBackground);
  --row-selected: var(--vscode-list-activeSelectionBackground);
  --row-selected-weak: var(--vscode-list-inactiveSelectionBackground);
  --row-attention: color-mix(in srgb, #cca700 32%, #181818);
  --badge: #616161;
  --badge-fg: #f8f8f8;
  --ring: var(--vscode-focusBorder);
  font-family: var(--cw-font-sans);
  font-size: 13px;
  color: var(--fg-1);
  background: var(--vscode-sideBar-background);
}
.vsc-pane [data-slot='session-browser'] > div > button:last-child { display: none }
.vsc-pane [data-shelved] { opacity: 0.55 }
`

function TitleAction({ label, icon: Icon, on, onClick }: { label: string; icon: LucideIcon; on?: boolean; onClick?: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      title={label}
      onClick={onClick}
      className={cn(
        'flex shrink-0 items-center rounded-[4px] p-[3px] text-(--vscode-icon-foreground) hover:bg-(--vscode-toolbar-hoverBackground)',
        on && 'bg-(--vscode-toolbar-activeBackground)',
      )}
    >
      <Icon className="size-4" strokeWidth={1.4} />
    </button>
  )
}

function PaneHeader({
  title,
  expanded,
  actions,
  badge,
  first,
  onToggle,
}: {
  title: string
  expanded: boolean
  actions?: ReactNode
  badge?: number
  first?: boolean
  onToggle?: () => void
}) {
  return (
    <div
      className={cn(
        'group/pane flex h-[22px] shrink-0 items-center gap-1 pr-2 pl-0.5',
        !first && 'border-t border-(--vscode-sideBarSectionHeader-border)',
      )}
    >
      <button
        type="button"
        aria-expanded={expanded}
        className="flex min-w-0 flex-1 items-center gap-1 self-stretch text-left"
        onClick={onToggle}
      >
        {expanded ? (
          <ChevronDown className="size-4 shrink-0" strokeWidth={1.4} />
        ) : (
          <ChevronRight className="size-4 shrink-0" strokeWidth={1.4} />
        )}
        <span className="truncate text-[11px] font-bold tracking-wide uppercase">{title}</span>
        {badge ? (
          <span className="ml-1 rounded-full bg-(--badge) px-1.5 text-[11px] leading-[16px] text-(--badge-fg) tabular-nums">{badge}</span>
        ) : null}
      </button>
      {actions && expanded ? <div className="flex items-center gap-0.5">{actions}</div> : null}
    </div>
  )
}

// The activity bar: WorkerDeck Search sits beside VS Code's own Search.
function activityItem(label: string, Icon: LucideIcon, on = false) {
  return (
    <div
      title={label}
      className={cn(
        'flex h-12 w-12 items-center justify-center border-l-2',
        on
          ? 'border-(--vscode-foreground) text-(--vscode-foreground)'
          : 'border-transparent text-[#868686] hover:text-(--vscode-foreground)',
      )}
    >
      <Icon className="size-6" strokeWidth={1.2} />
    </div>
  )
}

function ActivityBar() {
  const item = activityItem
  return (
    <div className="flex w-12 shrink-0 flex-col border-r border-(--border)">
      {item('Explorer', Files, true)}
      {item('Search (VS Code)', Search)}
      {item('Source Control', GitBranch)}
      {item('Extensions', Blocks)}
      {item('Search (WorkerDeck, was "Agent Search")', TextSearch)}
    </div>
  )
}

function SessionsPane({
  config,
  onConfigChange,
  extra,
  below,
  children,
}: {
  config: ViewConfig
  onConfigChange: (config: ViewConfig) => void
  extra?: ReactNode
  below?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="vsc-pane flex h-[640px] w-[348px] overflow-hidden">
      <style>{PANE_CSS}</style>
      <ActivityBar />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-[35px] shrink-0 items-center pl-5 text-[11px] tracking-wide text-(--vscode-foreground) uppercase">
          Explorer
        </div>
        <PaneHeader title="Workspace" expanded={false} first />
        <PaneHeader
          title="Agents"
          expanded
          actions={
            <>
              <TitleAction label="New Agent" icon={Plus} />
              <TitleAction label="New Group" icon={FolderPlus} onClick={() => onConfigChange(withNewGroup(config))} />
              {extra}
              <TitleAction label="Search Agents" icon={Search} />
              <TitleAction label="Filter Agents" icon={ListFilter} />
              <TitleAction label="More Actions: Refresh Agents" icon={Ellipsis} />
            </>
          }
        />
        <div className="min-h-0 flex-1 overflow-y-auto py-1 text-body-sm">{children}</div>
        {below}
        <PaneHeader title="Files" expanded={false} />
        <PaneHeader title="Outline" expanded={false} />
      </div>
    </div>
  )
}

// A second view beside Agents, collapsed by default, its count as the view badge. Rows restore on hover.
function ArchivedPane({
  rows,
  toggle,
  initialOpen = false,
}: {
  rows: SessionRow[]
  toggle: (row: SessionRow) => void
  initialOpen?: boolean
}) {
  const [open, setOpen] = useState(initialOpen)
  const [config, setConfig] = useConfig({ groupBy: 'none' })
  const count = rows.filter(isLeadOrSolo).length
  const restore = (row: SessionRow): ReactNode =>
    isLeadOrSolo(row) ? (
      <span className="opacity-0 transition-opacity group-hover/session:opacity-100 focus-within:opacity-100">
        <HeadingAction label={row.members?.length || row.info.agent?.leads ? 'Restore Team' : 'Restore Agent'} onClick={() => toggle(row)}>
          <ArchiveRestore className="size-3.5" />
        </HeadingAction>
      </span>
    ) : null
  return (
    <>
      <PaneHeader
        title="Archived Agents"
        expanded={open}
        badge={open ? undefined : count}
        onToggle={() => setOpen(!open)}
        actions={<TitleAction label="Deleted Agents (was Past Agents)" icon={Trash2} />}
      />
      {open ? (
        <div className="max-h-[220px] min-h-[60px] shrink-0 overflow-y-auto py-1 text-body-sm">
          {rows.length ? (
            <Browser
              rows={rows}
              config={config}
              onConfigChange={setConfig}
              rowActions={restore}
              rowMenu={(row) => menu(row, true, toggle)}
            />
          ) : (
            <div className="px-5 py-3 text-label text-fg-4">Right-click an agent and choose Move to Archived to put it aside.</div>
          )}
        </div>
      ) : null}
    </>
  )
}

export const A_ArchivedPanel: Story = { name: 'Archived Agents view', render: () => <ArchivedPanel /> }

export const A_ArchivedPanelOpen: Story = { name: 'Archived Agents view (open)', render: () => <ArchivedPanel initialOpen /> }

// "Agents" with its own "Archived Agents" view below, collapsed and badged with its count. Right-click (long-press on
// a phone) "Move to Archived" on a lead; hover an archived row for Restore. The trash icon opens deleted agents.
function ArchivedPanel({ initialOpen = false }: { initialOpen?: boolean }) {
  const [config, setConfig] = useConfig({})
  const { shelved, toggle } = useShelf()
  const { active, resting } = splitShelf(FLEET, shelved)
  return (
    <SessionsPane
      config={config}
      onConfigChange={setConfig}
      below={<ArchivedPane rows={resting} toggle={toggle} initialOpen={initialOpen} />}
    >
      <Browser rows={active} config={config} onConfigChange={setConfig} rowMenu={(row) => menu(row, false, toggle)} />
    </SessionsPane>
  )
}
