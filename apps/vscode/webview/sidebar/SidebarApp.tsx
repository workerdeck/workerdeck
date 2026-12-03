import { Archive, ArchiveRestore, Layers, Plug } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { WorkerDeckClient } from '@workerdeck/client'
import { DEFAULT_VIEW_CONFIG, splitArchived, type SessionRow } from '@workerdeck/protocol'
import type { SidebarState, SidebarToHost, SurfaceTarget } from '../../src/bridge-protocol.ts'
import type { AppHostMessage, Bridge } from '../bridge.ts'
import {
  AvatarDialog,
  SessionBrowser,
  SessionFilters,
  SessionSearch,
  WorktreesDialog,
  faceProjectOf,
  type SelectModifiers,
  type WorktreesTarget,
} from '@workerdeck/ui'
import { Empty, Key } from '../ui/Empty.tsx'
import { CardActions } from './CardActions.tsx'
import { SubsetLine } from './SubsetLine.tsx'
import { sessionMenuContext, teamLeadsFor } from '../../src/session-menu.ts'
import { buildRows, clearFilters, filterRows, normalizeViewConfig, subsetSummary, type ViewConfig } from '../../src/view-config.ts'

type Persisted = { config?: ViewConfig }

type RowMessage = Extract<SidebarToHost, { hostId: string; sessionId: string }>

type RowExtra<K extends RowMessage['kind']> = Omit<Extract<RowMessage, { kind: K }>, 'kind' | 'hostId' | 'sessionId'>

// Stamped on #root by the host: the Archived Agents view runs this same app over the archived rows.
const ARCHIVED = typeof document !== 'undefined' && document.getElementById('root')?.dataset.mode === 'archived'

const ARCHIVED_CONFIG: ViewConfig = { ...DEFAULT_VIEW_CONFIG, scoped: false, groupBy: 'none' }

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

// Cmd (macOS) / Ctrl (elsewhere) opens a tab in the active column, Alt/Option one to the side: the explorer's own modifiers.
function targetOf(modifiers: SelectModifiers): SurfaceTarget | undefined {
  if (IS_MAC ? modifiers.meta : modifiers.ctrl) {
    return 'editor'
  }
  if (modifiers.alt) {
    return 'editor-beside'
  }
  return undefined
}

export function SidebarApp({ bridge }: { bridge: Bridge }) {
  const [state, setState] = useState<SidebarState | undefined>(undefined)
  // Merged, never replaced: the host sends each hash once as it resolves.
  const [projectIcons, setProjectIcons] = useState<Record<string, string>>({})
  const [searchOpen, setSearchOpen] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [avatarFor, setAvatarFor] = useState<{ hostId: string; sessionId: string }>()
  const persisted = bridge.getState<Persisted>()
  // Normalized: a config persisted by an older build is missing newer fields, or groups by the retired gateway facet.
  const [config, setConfig] = useState<ViewConfig>(() => (ARCHIVED ? ARCHIVED_CONFIG : normalizeViewConfig(persisted?.config)))
  const [newGroupRequest, setNewGroupRequest] = useState(0)

  // The view config outlives a reload - VS Code tears webviews down freely.
  useEffect(() => {
    if (!ARCHIVED) {
      bridge.setState<Persisted>({ config })
    }
  }, [bridge, config])

  useEffect(() => {
    if (!ARCHIVED) {
      bridge.post({ kind: 'wd-view-config', config })
    }
  }, [bridge, config])

  useEffect(
    () =>
      bridge.onHostMessage((msg: AppHostMessage) => {
        switch (msg.kind) {
          case 'wd-sidebar-state': {
            setState(msg.state)
            return
          }
          case 'wd-project-icons': {
            setProjectIcons((held) => ({ ...held, ...msg.icons }))
            return
          }
          case 'wd-avatar-picker': {
            setAvatarFor({ hostId: msg.hostId, sessionId: msg.sessionId })
            return
          }
          case 'wd-search-open': {
            setSearchOpen(msg.open)
            if (!msg.open) {
              setConfig((held) => (held.search ? { ...held, search: '' } : held))
            }
            return
          }
          case 'wd-filters-toggle': {
            setFiltersOpen((open) => !open)
            return
          }
          case 'wd-new-group': {
            setNewGroupRequest((n) => n + 1)
            return
          }
        }
      }),
    [bridge],
  )

  const hosts = state?.hosts ?? []
  const relays = useMemo(() => Object.fromEntries(hosts.map((host) => [host.id, host.relay])), [hosts])
  const scope = state?.scope
  const rows = useMemo(() => {
    const split = splitArchived(buildRows(state))
    return ARCHIVED ? split.archived : split.active
  }, [state])
  const gateways = useMemo(() => hosts.map((host) => ({ id: host.id, name: host.name })), [hosts])
  const filtered = useMemo(() => filterRows(rows, config, scope), [rows, config, scope])
  const connected = hosts.filter((h) => h.probe === 'connected')
  const subset = subsetSummary(config, scope, filtered.length, rows.length)
  const selected = state?.selected
  const isActive = (row: SessionRow) => selected?.hostId === row.hostId && selected.sessionId === row.info.id
  const avatarInfo = avatarFor ? state?.sessions[avatarFor.hostId]?.find((s) => s.id === avatarFor.sessionId) : undefined
  const avatarAgent = avatarInfo?.agent && { ...avatarInfo.agent, project: faceProjectOf(avatarInfo) }
  const avatarBaseUrl = avatarFor ? hosts.find((h) => h.id === avatarFor.hostId)?.baseUrl : undefined
  const avatarClient = useMemo(
    () =>
      avatarBaseUrl
        ? new WorkerDeckClient({ baseUrl: avatarBaseUrl, fetchImpl: bridge.fetch, WebSocketImpl: bridge.WebSocketImpl })
        : undefined,
    [bridge, avatarBaseUrl],
  )
  const [worktreesOf, setWorktreesOf] = useState<WorktreesTarget>()
  const worktreesBaseUrl = worktreesOf ? hosts.find((h) => h.id === worktreesOf.hostId)?.baseUrl : undefined
  const worktreesClient = useMemo(
    () =>
      worktreesBaseUrl
        ? new WorkerDeckClient({ baseUrl: worktreesBaseUrl, fetchImpl: bridge.fetch, WebSocketImpl: bridge.WebSocketImpl })
        : undefined,
    [bridge, worktreesBaseUrl],
  )
  const postRow = <K extends RowMessage['kind']>(kind: K, row: SessionRow, extra: RowExtra<K>) =>
    bridge.post({ kind, hostId: row.hostId, sessionId: row.info.id, ...extra } as RowMessage)

  return (
    <div className="flex h-screen flex-col text-body-sm">
      {searchOpen ? (
        <SessionSearch
          value={config.search}
          onChange={(search) => setConfig({ ...config, search })}
          autoFocus
          className="shrink-0 border-b border-border px-2 py-1.5"
          inputClassName="h-6 text-body-sm"
        />
      ) : null}
      {filtersOpen ? (
        <>
          <div aria-hidden className="fixed inset-0 z-40" onMouseDown={() => setFiltersOpen(false)} />
          <div
            role="dialog"
            aria-label="Session filters"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setFiltersOpen(false)
              }
            }}
            className="fixed top-1 right-1 z-50 max-h-[calc(100vh-0.5rem)] w-[min(20rem,calc(100vw-0.5rem))] overflow-y-auto rounded-md border border-border bg-surface p-2 shadow-(--shadow-lg)"
          >
            <SessionFilters config={config} onConfigChange={setConfig} rows={rows} scope={scope} gateways={gateways} />
          </div>
        </>
      ) : null}

      {subset ? <SubsetLine subset={subset} onClear={() => setConfig(clearFilters(config))} /> : null}

      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {hosts.length === 0 ? (
          <Empty
            icon={<Plug />}
            title="No gateways yet"
            description={
              <>
                Start one with <code className="font-mono">npx workerdeck</code>, then add it in the Gateways view below.
              </>
            }
          />
        ) : connected.length === 0 ? (
          <Unreachable hosts={hosts} />
        ) : (
          <SessionBrowser
            rows={rows}
            config={config}
            onConfigChange={setConfig}
            scope={scope}
            showControls={false}
            showSearch={false}
            showSubset={false}
            showTime={false}
            gatewayCount={hosts.length}
            relays={relays}
            projectIcons={projectIcons}
            isActive={isActive}
            activeSubagentId={selected?.subagentToolUseId}
            activeShellId={selected?.shellId}
            showNewGroup={false}
            newGroupRequest={ARCHIVED ? undefined : newGroupRequest}
            rowActions={(row) => (
              <>
                <CardActions inEditor={state?.open?.[`${row.hostId}:${row.info.id}`] === 'editor'} />
                {ARCHIVED && row.info.agent && row.info.agent.lead === undefined ? (
                  <RestoreButton
                    team={Boolean(row.info.agent.leads)}
                    onRestore={() => postRow('wd-archive-agent', row, { archived: false })}
                  />
                ) : null}
              </>
            )}
            rowAttributes={(row) => ({
              'data-vscode-context': sessionMenuContext(row.info, row.hostId, {
                surface: state?.open?.[`${row.hostId}:${row.info.id}`] === 'editor' ? 'editor' : 'panel',
                hasLeads: teamLeadsFor(state?.sessions[row.hostId] ?? [], row.info).length > 0,
              }),
            })}
            onSelect={(row, modifiers) => postRow('wd-select-session', row, { target: targetOf(modifiers) })}
            onSelectSubagent={(row, subagentToolUseId) => postRow('wd-select-session', row, { subagentToolUseId })}
            onSelectTask={(row, task) => postRow('wd-select-session', row, { revealToolUseId: task.toolUseId })}
            onStopTask={(row, toolUseId) => postRow('wd-stop-task', row, { toolUseId })}
            onSelectShell={(row, shellId) => postRow('wd-select-session', row, { shellId })}
            onKillShell={(row, shellId) => postRow('wd-kill-shell', row, { shellId })}
            onShellAgentWrite={(row, shellId, enabled) => postRow('wd-shell-agent-write', row, { shellId, enabled })}
            onShellKeepAwake={(row, shellId, enabled) => postRow('wd-shell-keep-awake', row, { shellId, enabled })}
            onRename={(row, title) => postRow('wd-rename-session', row, { title })}
            onRenameAgent={(row, name) => postRow('wd-rename-agent', row, { name })}
            onTeamMove={
              ARCHIVED
                ? undefined
                : (move) =>
                    postRow('wd-team-move', move.row, {
                      leadSessionId: move.lead?.info.id ?? null,
                      ...(move.lead && move.lead.hostId !== move.row.hostId ? { leadHostId: move.lead.hostId } : {}),
                      order: move.order,
                      siblings: move.siblings?.map((s) => ({ hostId: s.row.hostId, sessionId: s.row.info.id, order: s.order })),
                    })
            }
            onCreateInGroup={(target) => bridge.post({ kind: 'wd-new-agent', hostId: target.hostId, cwd: target.cwd })}
            onShowWorktrees={setWorktreesOf}
            emptyState={
              ARCHIVED ? (
                <Empty
                  icon={<Archive />}
                  title="No archived agents"
                  description="Right-click an agent and choose Move to Archived to put it aside."
                />
              ) : (
                <Empty
                  icon={<Layers />}
                  title="No agents yet"
                  description={
                    <>
                      Start one with <Key>+</Key> above.
                    </>
                  }
                />
              )
            }
          />
        )}
      </div>
      <AvatarDialog client={avatarClient} agent={avatarAgent} onClose={() => setAvatarFor(undefined)} />
      {worktreesOf && worktreesClient ? (
        <WorktreesDialog
          source={worktreesClient}
          project={worktreesOf.project}
          label={worktreesOf.label}
          open
          onOpenChange={(next) => (next ? undefined : setWorktreesOf(undefined))}
        />
      ) : null}
    </div>
  )
}

function RestoreButton({ team, onRestore }: { team: boolean; onRestore: () => void }) {
  const label = team ? 'Restore team' : 'Restore agent'
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className="flex size-5 shrink-0 items-center justify-center rounded-[4px] text-fg-3 opacity-0 transition-opacity group-hover/session:opacity-100 hover:bg-row-hover hover:text-fg-1 focus-visible:opacity-100"
      onClick={(e) => {
        e.stopPropagation()
        onRestore()
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <ArchiveRestore className="size-3.5" />
    </button>
  )
}

function Unreachable({ hosts }: { hosts: SidebarState['hosts'] }) {
  const pending = hosts.some((h) => h.probe === 'pending')
  const unauthorized = hosts.some((h) => h.probe === 'unauthorized')
  return (
    <Empty
      icon={<Plug />}
      title={pending ? 'Connecting…' : unauthorized ? 'Unauthorized' : 'No gateway reachable'}
      description={
        unauthorized
          ? 'Check the gateway’s auth key in the Gateways view.'
          : pending
            ? 'Reaching the configured gateways.'
            : 'Is `npx workerdeck` still running?'
      }
    />
  )
}
