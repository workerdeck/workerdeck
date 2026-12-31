import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react'
import type { WorkerDeckClient } from '@workerdeck/client'
import {
  PROTOCOL_VERSION,
  catchUpItems,
  leadFleet,
  mergeUsage,
  orderUsageWindows,
  sessionTasks,
  usageInfos,
  type FleetRow,
  type ModelOption,
  type PermissionMode,
  type RateLimitInfo,
  type SessionRow,
  type SessionTask,
  type ShellInfo,
  type SkillInfo,
  type SubagentInfo,
} from '@workerdeck/protocol'
import {
  conversationReadOnly,
  usePastView,
  useAttachments,
  useClaudeSession,
  useDraft,
  useHostFileSearch,
  usePeerSessions,
  usePresence,
  useProfileUsage,
  type ConnectionState,
  type TranscriptState,
} from '@workerdeck/react'
import { ChartPie, FolderTree, Gauge, Info, MoreHorizontal, Plug, Sparkles, TriangleAlert, X, type LucideIcon } from 'lucide-react'
import { cn } from '../../lib/utils.ts'
import { Button } from '../ui/Button.tsx'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/Menu.tsx'
import { Composer, type ComposerHandle } from './Composer.tsx'
import {
  buildClientCommands,
  composerCommandRows,
  matchClientCommand,
  mergeComposerRows,
  skillPrompt,
  type ComposerCommandRow,
} from './composer-commands.ts'
import { ContextDialog } from './ContextDialog.tsx'
import { HostFilesDialog } from './HostFilesDialog.tsx'
import { McpDialog } from './McpDialog.tsx'
import { SkillsDialog } from './SkillsDialog.tsx'
import { ModelSelect } from './ModelSelect.tsx'
import { EffortSelect, effortChoices } from './EffortSelect.tsx'
import { PermissionModeSelect, permissionModeChoices, type PermissionModeChoice } from './PermissionModeSelect.tsx'
import { SubagentStrip } from './SubagentStrip.tsx'
import { FleetStrip } from './FleetStrip.tsx'
import { useSubagentFrame } from './use-subagent-frame.ts'
import { ShellStrip } from './ShellStrip.tsx'
import { ShellTerminal } from './ShellTerminal.tsx'
import { useShellFrame } from './use-shell-frame.ts'
import {
  BookmarkProvider,
  TaskControlProvider,
  type BookmarkHandle,
  type TaskControlHandle,
  type TerminalAffordances,
} from '../terminal/affordances.tsx'
import type { FileLinkOpener } from '../terminal/file-link.tsx'
import { backgroundableSince, SEND_NOW_AFTER_MS } from '../terminal/live-tool.ts'
import { useTicker } from '../terminal/items.tsx'
import { PastBanner } from './PastBanner.tsx'
import { useQuestionSplit } from './use-question-split.tsx'
import { ApprovalPrompts, hasQuestion, type ApprovalPromptProps } from './ApprovalPrompts.tsx'
import { SessionPanelProviders } from './session-panel-providers.tsx'
import { useCatchUp, type CatchUpMark } from './use-catch-up.ts'
import { useHostImage } from './use-host-image.ts'
import { SessionInfoDialog } from './SessionInfoDialog.tsx'
import { ParkedQuestions, ParkedQuestionsButton } from './ParkedQuestions.tsx'
import { StatusBar } from './StatusBar.tsx'
import { Transcript } from './Transcript.tsx'
import { SpeakerProvider } from '../terminal/peer-names.tsx'
import { DrawnMarksProvider, LiveThoughtsProvider } from '../terminal/row-mark.tsx'
import { TerminalSurface } from '../terminal/surface.tsx'
import { LivePresence, useRowReactions } from './Presence.tsx'
import { hasCompany } from './presence-view.ts'
import type { WidgetHost } from '../../lib/widget-calls.ts'
import { LiveBar, useAgentNameRenderer, useCast, useExperienceLane, useFreshApprovals, useLiveStatus } from './experience.tsx'
import { useToolResultImages } from './tool-result-image.tsx'
import { useAttachmentImages } from './attachment-image.tsx'
import { ImageViewerProvider } from './image-viewer.tsx'
import { UsageDialog } from './UsageDialog.tsx'

export type TerminalMetrics = { fontSize?: number; lineHeight?: number }

export type { ApprovalPromptProps }

export interface SessionPanelProps {
  client: WorkerDeckClient
  sessionId: string | undefined
  // A past conversation of `sessionId`: attached read-only, with its banner.
  conversation?: number
  header?: ReactNode | ((slots: { actions: ReactNode }) => ReactNode)
  panelSurface?: 'internal' | 'external'
  statusSurface?: 'internal' | 'external'
  statusPlacement?: 'top' | 'bottom'
  onOpenPanel?: (panel: SessionSurfacePanel) => void
  onVitals?: (vitals: SessionVitals) => void
  affordances?: TerminalAffordances | boolean
  terminalMetrics?: TerminalMetrics
  scrubber?: boolean
  // Bookmarked transcript item ids - the host owns membership and persistence.
  bookmarks?: readonly string[]
  // The `#` rows' sessions, keyed by session id, for their faces.
  peerRows?: Readonly<Record<string, SessionRow>>
  // A lead's fleet strip names its members that need a person; this opens one. Without it the names are plain text.
  onOpenSession?: (sessionId: string) => void
  onToggleBookmark?: (itemId: string) => void
  // Where a file link in the transcript goes. Without it, such a link stays an ordinary anchor.
  onOpenFile?: FileLinkOpener
  reveal?: { toolUseId: string; nonce: number }
  openSubagent?: { toolUseId: string; nonce: number }
  onSubagentChange?: (toolUseId: string | undefined) => void
  // Host request to drill in to a shell's terminal; `shellId: undefined` withdraws it (Back/Forward).
  openShell?: { shellId: string; nonce: number }
  onShellChange?: (shellId: string | undefined) => void
  // The attach frame's `state.session` never refreshes, so a host that polls the sessions list passes the live records here.
  subagents?: SubagentInfo[]
  shells?: ShellInfo[]
  stickyPrompt?: boolean
  hideThinking?: boolean
  controlsSurface?: 'internal' | 'external' | 'status'
  onControls?: (controls: SessionControls | undefined) => void
  focusComposerOnClick?: boolean
  unseen?: CatchUpMark
  readOnly?: boolean
  approvalPrompts?: Record<string, ComponentType<ApprovalPromptProps>>
  cacheTranscript?: boolean
  emptyState?: ReactNode
  onLinkClick?: (href: string) => boolean | void
  // "Go to current" on a past conversation's banner; without it the banner offers no way back.
  onGoToCurrent?: (conversation: number) => void
  fontSize?: number
  // The multiplayer look: a speaker lane with faces and name lines, the approval card, the live bar above the composer.
  experience?: boolean
  // Draws the widgets of `widget_show` calls in their rows.
  widgets?: WidgetHost
  // Undefined leaves presence off; false receives others while hiding this viewer, true publishes viewing and typing.
  presenceFocused?: boolean
  className?: string
}

export type SessionControls = {
  setModel: (model?: string) => void
  setEffort: (effort?: string) => void
  setPermissionMode: (mode: PermissionMode) => void
  interrupt: () => void
  openQuestions?: () => void
  focusComposer: () => void
  insertComposerText: (text: string) => void
}

const INTERACTIVE = [
  'button',
  'a',
  'input',
  'textarea',
  'select',
  'summary',
  'img',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="menuitem"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="tab"]',
  '[role="separator"]',
].join(',')

export type SessionSurfacePanel = 'info' | 'context' | 'usage' | 'mcp' | 'files' | 'skills' | 'tasks'
type Panel = SessionSurfacePanel
type MenuPanel = Exclude<Panel, 'tasks'>

const PANEL_ITEMS: { panel: MenuPanel; label: string; Icon: LucideIcon }[] = [
  { panel: 'context', label: 'Context', Icon: ChartPie },
  { panel: 'usage', label: 'Usage', Icon: Gauge },
  { panel: 'info', label: 'Session info', Icon: Info },
  { panel: 'mcp', label: 'MCP servers', Icon: Plug },
  { panel: 'skills', label: 'Skills', Icon: Sparkles },
  { panel: 'files', label: 'Project files', Icon: FolderTree },
]

export type SessionVitals = {
  status: TranscriptState['status']
  connection: ConnectionState
  engine: TranscriptState['engine']
  capabilities: TranscriptState['capabilities']
  model: string | undefined
  models: ModelOption[]
  defaultModel?: string
  effort: TranscriptState['effort']
  efforts: readonly string[]
  permissionMode: TranscriptState['permissionMode']
  permissionModes: PermissionModeChoice[]
  skills: SkillInfo[] | undefined
  // Everything `/` offers this session, flattened for a native host that cannot run the composer's own merge.
  composerCommands: ComposerCommandRow[]
  cwd: TranscriptState['cwd']
  contextUsage: TranscriptState['contextUsage']
  openQuestions?: number
  tasks: SessionTask[]
  usesSetupToken?: boolean
  rateLimits: TranscriptState['rateLimits']
  // When the newest window in `rateLimits` was reported, as event time - not receive time. External chrome (the
  // VS Code status bar, iOS) cannot otherwise tell a live reading from one a days-old session just replayed.
  // Absent means unknown, which is not the same as fresh.
  rateLimitsUpdatedAt: number | undefined
  itemCount: number
  // The conversation `itemCount` counts items of, so a read mark never carries the position into another one.
  conversation: number | undefined
  totalCostUsd: number
}

export function SessionPanel({
  client,
  sessionId,
  conversation,
  header,
  panelSurface = 'internal',
  statusSurface = 'internal',
  statusPlacement = 'top',
  onOpenPanel,
  onVitals,
  affordances,
  terminalMetrics,
  scrubber = false,
  bookmarks,
  peerRows,
  onOpenSession,
  onToggleBookmark,
  reveal,
  subagents,
  shells,
  openSubagent,
  onSubagentChange,
  openShell,
  onShellChange,
  stickyPrompt = false,
  hideThinking = false,
  controlsSurface = 'internal',
  onControls,
  focusComposerOnClick = false,
  unseen,
  readOnly: hostReadOnly = false,
  approvalPrompts,
  cacheTranscript,
  emptyState,
  onLinkClick,
  onOpenFile,
  onGoToCurrent,
  fontSize,
  experience = false,
  widgets,
  presenceFocused,
  className,
}: SessionPanelProps) {
  const address = useMemo(
    () => (sessionId === undefined ? undefined : { id: sessionId, ...(conversation === undefined ? {} : { conversation }) }),
    [sessionId, conversation],
  )
  const cell = {
    fontSize: terminalMetrics?.fontSize ?? fontSize,
    lineHeight: terminalMetrics?.lineHeight ?? (fontSize !== undefined ? Math.round(fontSize * (18 / 13)) : undefined),
  }

  const external = panelSurface === 'external'
  const statusExternal = statusSurface === 'external'
  const controlsInStatus = controlsSurface === 'status' && !statusExternal
  const controlsExternal = controlsSurface === 'external' || controlsInStatus
  const [sendingAnswer, setSendingAnswer] = useState<string>()
  const [protocolError, setProtocolError] = useState<string | undefined>(undefined)
  const [panel, setPanel] = useState<Panel | undefined>()
  const {
    state,
    connection,
    replaying,
    protocolMismatch,
    shell,
    you,
    pricing,
    models,
    effectiveModel,
    handle,
    send,
    runShell,
    answerQuestion,
    approve,
    deny,
    interrupt,
    backgroundTask,
    clearContext,
    setModel,
    setEffort,
    setPermissionMode,
    reconnectNow,
    loadFullResult,
    loadShellOutput,
    verifyShell,
    killShell,
    setShellAgentWrite,
    setShellKeepAwake,
  } = useClaudeSession(client, address, {
    onProtocolError: (message) => {
      setSendingAnswer(undefined)
      setProtocolError(message)
    },
    cacheTranscript,
  })
  const {
    shellId: framedShellId,
    enterShell,
    leaveShell,
    returnReveal: shellReturnReveal,
    shell: framedShell,
    label: framedShellLabel,
  } = useShellFrame({ sessionId, items: state.items, session: state.session, shells, reveal, openShell, onShellChange })
  const agentWrite = state.session?.shellAgentWrite !== undefined ? setShellAgentWrite : undefined
  const shellActions = useMemo(
    () => ({
      loadOutput: loadShellOutput,
      verify: verifyShell,
      kill: killShell,
      open: enterShell,
      agentWrite,
      keepAwake: setShellKeepAwake,
    }),
    [loadShellOutput, verifyShell, killShell, enterShell, agentWrite, setShellKeepAwake],
  )
  useEffect(() => setProtocolError(undefined), [sessionId])
  const {
    subagentId,
    enterSubagent,
    leaveSubagent,
    returnReveal,
    frameItems: subagentFrameItems,
    task: subagentTask,
    fallbackLabel: subagentFallbackLabel,
  } = useSubagentFrame({ sessionId, items: state.items, session: state.session, reveal, openSubagent, onSubagentChange })

  // Two frames, one reveal slot: the more recent exit wins, so leaving a shell never lands on the
  // row a sub-agent frame left behind.
  const frameReturnReveal = useMemo(() => {
    if (returnReveal && shellReturnReveal) {
      return returnReveal.nonce >= shellReturnReveal.nonce ? returnReveal : shellReturnReveal
    }
    return returnReveal ?? shellReturnReveal
  }, [returnReveal, shellReturnReveal])

  const { mark: catchUp, dismiss: dismissCatchUp } = useCatchUp(sessionId, unseen)
  const catchUpStart = catchUp ? catchUpItems(catchUp, state.session?.conversation) : 0
  const newCount = catchUp ? Math.max(0, state.items.length - catchUpStart) : 0

  const openPanel = useCallback(
    (target: SessionSurfacePanel) => {
      if (external) {
        onOpenPanel?.(target)
      } else {
        setPanel(target)
      }
    },
    [external, onOpenPanel],
  )
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        reconnectNow()
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [reconnectNow])
  const leadRow = sessionId === undefined ? undefined : peerRows?.[sessionId]
  const cast = useCast({ sessionId, session: state.session, peerRows, you })
  const freshApprovals = useFreshApprovals(experience ? handle : undefined, state.session, state.pendingApprovals)
  const agentName = useAgentNameRenderer(cast)
  const liveStatus = useLiveStatus(state, leadRow?.info ?? state.session, experience ? handle : undefined)
  const presence = usePresence(handle, experience ? presenceFocused : undefined)
  const readOnly = conversationReadOnly(hostReadOnly, address)
  const questions = !readOnly && state.session?.id === sessionId ? state.questions : undefined
  const [minimized, setMinimized] = useState(false)
  const blocking = !readOnly && state.capabilities.interactiveApprovals && state.pendingApprovals.length > 0
  const composing = !readOnly && subagentId === undefined && framedShellId === undefined
  const questionsButton =
    questions?.length && (blocking || minimized) ? (
      <ParkedQuestionsButton count={questions.length} blocking={blocking} onReopen={() => setMinimized(false)} />
    ) : null
  const panelRef = useRef<HTMLDivElement>(null)
  const split = useQuestionSplit(
    panelRef,
    blocking ? hasQuestion(state.pendingApprovals, approvalPrompts) : !!questions?.length && !minimized,
  )
  useEffect(() => {
    if (!questions) {
      setMinimized(false)
    }
  }, [questions])
  useEffect(() => {
    if (connection !== 'live' || !questions?.some((question) => question.id === sendingAnswer)) {
      setSendingAnswer(undefined)
    }
  }, [questions, connection, sendingAnswer])
  const rowReactions = useRowReactions({
    reactions: presence.reactions,
    selfKey: presence.selfKey,
    setReaction: readOnly ? undefined : presence.setReaction,
  })
  const lane = useExperienceLane(cast, freshApprovals, rowReactions)
  const company = hasCompany(presence.viewers, presence.selfKey)
  const askedAt = useCallback(
    (toolUseId: string) => {
      const call = state.items.find((item) => item.kind === 'tool_call' && item.id === toolUseId)
      return call?.kind === 'tool_call' ? call.ts : undefined
    },
    [state.items],
  )
  const fleet = useMemo(() => (leadRow && peerRows ? leadFleet(leadRow, Object.values(peerRows)) : []), [leadRow, peerRows])
  const retryStart = useCallback(
    async (row: FleetRow) => {
      try {
        await client.retryConversationStart(row.id, row.retry!.n, row.retry!.at)
      } catch (error) {
        setProtocolError(`Could not start ${row.name}: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
    [client],
  )

  const capabilities = state.capabilities

  const {
    usage: profileUsage,
    spend: profileSpend,
    usesSetupToken,
  } = useProfileUsage(client, state.session?.profile, {
    enabled: capabilities.rateLimits,
  })
  const usage = useMemo(
    () => mergeUsage({ rateLimits: state.rateLimits, updatedAt: state.rateLimitsUpdatedAt }, profileUsage),
    [state.rateLimits, state.rateLimitsUpdatedAt, profileUsage],
  )
  const rateLimits: Record<string, RateLimitInfo> | undefined = useMemo(
    () => (Object.keys(usage).length > 0 ? usageInfos(usage) : undefined),
    [usage],
  )
  const usageUpdatedAt = useMemo(() => {
    const stamps = Object.values(usage).map((w) => w.updatedAt)
    return stamps.length > 0 ? Math.max(...stamps) : undefined
  }, [usage])

  const tasks = useMemo(
    () => sessionTasks({ checklist: state.checklist, subagents: subagents ?? state.session?.subagents }),
    [state.checklist, subagents, state.session?.subagents],
  )

  const hasModels = models.length > 0
  const efforts = useMemo(
    () => effortChoices(models, effectiveModel ?? state.model, capabilities),
    [models, effectiveModel, state.model, capabilities],
  )
  const clientCommands = useMemo(
    () => buildClientCommands({ capabilities, hasModels, efforts, setModel, setEffort, setPermissionMode, clearContext, openPanel }),
    [capabilities, hasModels, efforts, openPanel, clearContext, setModel, setEffort, setPermissionMode],
  )

  const composerCommands = useMemo(
    () =>
      composerCommandRows(
        mergeComposerRows({
          commands: capabilities.slashCommands ? state.commands : undefined,
          clientCommands,
          skills: capabilities.skillsList ? state.skills : undefined,
        }),
      ),
    [capabilities.slashCommands, capabilities.skillsList, state.commands, state.skills, clientCommands],
  )

  const onVitalsRef = useRef(onVitals)
  onVitalsRef.current = onVitals
  const vitalsModel = effectiveModel ?? state.model
  const permissionModes = useMemo(
    () => permissionModeChoices(capabilities.permissionModes, state.session?.canBypassPermissions),
    [capabilities.permissionModes, state.session?.canBypassPermissions],
  )
  const vitals: SessionVitals = {
    status: state.status,
    connection,
    engine: state.engine,
    capabilities: state.capabilities,
    model: vitalsModel,
    models,
    defaultModel: state.defaultModel,
    effort: state.effort,
    efforts,
    permissionMode: state.permissionMode,
    permissionModes,
    skills: state.skills,
    composerCommands,
    cwd: state.cwd,
    contextUsage: state.contextUsage,
    tasks,
    openQuestions: questions?.length,
    rateLimits,
    usesSetupToken,
    rateLimitsUpdatedAt: usageUpdatedAt,
    itemCount: state.items.length,
    conversation: state.session?.conversation,
    totalCostUsd: state.totalCostUsd,
  }
  const lastVitals = useRef<SessionVitals | undefined>(undefined)
  // Every render, compared field by field: a streamed token changes none of them and never reaches the host.
  useEffect(() => {
    if (lastVitals.current && sameVitals(lastVitals.current, vitals)) {
      return
    }
    lastVitals.current = vitals
    onVitalsRef.current?.(vitals)
  })

  const onControlsRef = useRef(onControls)
  onControlsRef.current = onControls
  const setters = useRef({ setModel, setEffort, setPermissionMode, interrupt })
  setters.current = { setModel, setEffort, setPermissionMode, interrupt }
  const controls = useRef<SessionControls>({
    setModel: (model) => setters.current.setModel(model),
    setEffort: (effort) => setters.current.setEffort(effort),
    setPermissionMode: (mode) => setters.current.setPermissionMode(mode),
    interrupt: () => setters.current.interrupt(),
    openQuestions: () => setMinimized(false),
    focusComposer: () => composerRef.current?.focus(),
    insertComposerText: (text) => composerRef.current?.insertText(text),
  })
  useEffect(() => {
    const handler = onControlsRef.current
    handler?.(controls.current)
    return () => handler?.(undefined)
  }, [sessionId])
  const bookmarkSet = useMemo(() => new Set(bookmarks ?? []), [bookmarks])
  const bookmarkHandle = useMemo<BookmarkHandle | undefined>(
    () => (onToggleBookmark ? { has: (id) => bookmarkSet.has(id), toggle: onToggleBookmark } : undefined),
    [bookmarkSet, onToggleBookmark],
  )

  const past = usePastView(client, address, state.session)
  const canBackgroundTasks = !readOnly && capabilities.backgroundTasks === true
  const taskControl = useMemo<TaskControlHandle | undefined>(
    () => (canBackgroundTasks ? { background: backgroundTask } : undefined),
    [canBackgroundTasks, backgroundTask],
  )

  const busy = state.status === 'running' || state.status === 'awaiting_approval'
  const ended = state.status === 'failed' || state.status === 'closed'
  const attachments = useAttachments(client, sessionId, {
    capabilities,
    engine: state.engine,
  })
  const hostFiles = useHostFileSearch(client, state.cwd)
  // Read here rather than taken as a prop, the way file search is: every embedding that has a
  // gateway has the sessions list, and a host that has to wire it would be a host that forgets to.
  const peers = usePeerSessions(client, sessionId)
  const draft = useDraft(client, sessionId)
  // Stable identity: an inline arrow here would bust the Composer's `triggers`
  // memo on every streaming re-render, and with it every prompt-area callback
  // keyed on the triggers.
  const searchComposerFiles = useCallback(
    (query: string, options: { signal: AbortSignal }) => hostFiles.search(query, { ...options, limit: 8 }),
    [hostFiles.search],
  )
  const windows = useMemo(() => orderUsageWindows(usage), [usage])
  const hostImage = useHostImage(client, sessionId, state.producedFiles)
  const fileUrl = useMemo(() => (sessionId ? (path: string) => client.sessionFileUrl(sessionId, path) : undefined), [client, sessionId])
  const attachmentUrl = useMemo(() => (sessionId ? (id: string) => client.attachmentUrl(sessionId, id) : undefined), [client, sessionId])
  const resultImages = useToolResultImages(client, sessionId)
  const attachmentImages = useAttachmentImages(client, sessionId)
  const composerRef = useRef<ComposerHandle>(null)
  const jumpToRecap = useRef<(() => void) | null>(null)
  const repinTranscript = useRef<(() => void) | null>(null)

  const handleSend = (text: string, attachmentIds: string[]) => {
    if (attachmentIds.length === 0) {
      const local = matchClientCommand(text, clientCommands)
      if (local && local.command.run(local.args)) {
        return
      }
    }
    dismissCatchUp()
    repinTranscript.current?.()
    send(text, attachmentIds)
  }

  const foregroundSince = canBackgroundTasks ? backgroundableSince(state.items) : undefined
  const tick = useTicker(foregroundSince !== undefined)
  const runningForeground = foregroundSince !== undefined && tick - foregroundSince >= SEND_NOW_AFTER_MS
  const handleSendNow = (text: string, attachmentIds: string[]) => {
    handleSend(text, attachmentIds)
    backgroundTask()
  }
  const latestSend = useRef({ handleSend, handleSendNow })
  useLayoutEffect(() => {
    latestSend.current = { handleSend, handleSendNow }
  })
  const stableSend = useCallback((text: string, attachmentIds: string[]) => latestSend.current.handleSend(text, attachmentIds), [])
  const stableSendNow = useCallback((text: string, attachmentIds: string[]) => latestSend.current.handleSendNow(text, attachmentIds), [])

  const menuShows: Record<MenuPanel, boolean> = {
    context: capabilities.contextUsage,
    usage: capabilities.rateLimits,
    info: true,
    mcp: capabilities.mcpStatus && past === undefined,
    skills: capabilities.skillsList && past === undefined,
    files: hostFiles.available && past === undefined,
  }
  const actionsMenu = (
    <Menu>
      <MenuTrigger
        render={
          <Button variant="ghost" size="icon-sm" aria-label="Session actions">
            <MoreHorizontal className="size-4" />
          </Button>
        }
      />
      <MenuContent>
        {PANEL_ITEMS.filter((item) => menuShows[item.panel]).map(({ panel: target, label, Icon }) => (
          <MenuItem key={target} onClick={() => openPanel(target)}>
            <Icon className="size-3.5 text-fg-3" /> {label}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  )

  const menu = external ? null : actionsMenu
  const dialog = (target: Panel) => ({ open: panel === target, onOpenChange: (next: boolean) => setPanel(next ? target : undefined) })
  const headerTakesActions = typeof header === 'function'

  const sessionControls = (
    <>
      {models.length ? (
        <ModelSelect
          models={models}
          model={effectiveModel}
          defaultModel={state.defaultModel}
          onModelChange={setModel}
          disabled={ended}
          className={controlsInStatus ? 'h-5' : undefined}
        />
      ) : null}
      {efforts.length && state.effort !== null ? (
        <EffortSelect
          efforts={efforts}
          effort={state.effort}
          onEffortChange={setEffort}
          disabled={ended}
          className={controlsInStatus ? 'h-5' : undefined}
        />
      ) : null}
      {state.permissionMode ? (
        <PermissionModeSelect
          mode={state.permissionMode}
          onModeChange={setPermissionMode}
          modes={capabilities.permissionModes}
          canBypass={state.session?.canBypassPermissions}
          disabled={ended}
          className={controlsInStatus ? 'h-5' : undefined}
        />
      ) : null}
    </>
  )

  const statusBar = statusExternal ? null : (
    <StatusBar
      state={state}
      usesSetupToken={usesSetupToken}
      rateLimits={rateLimits}
      connection={connection}
      placement={statusPlacement}
      controls={controlsInStatus && !readOnly ? sessionControls : undefined}
      onOpenStatus={external && !onOpenPanel ? undefined : () => openPanel('info')}
      onOpenContext={external && !onOpenPanel ? undefined : () => openPanel('context')}
      onOpenUsage={external && !onOpenPanel ? undefined : () => openPanel('usage')}
      actions={headerTakesActions ? undefined : menu}
    />
  )

  const fileLinks = useMemo(() => (onOpenFile ? { cwd: state.cwd, open: onOpenFile } : undefined), [onOpenFile, state.cwd])

  useEffect(() => {
    if (!onLinkClick) {
      return
    }
    const el = panelRef.current
    if (!el) {
      return
    }
    const handler = (e: MouseEvent) => {
      const anchor = (e.target as HTMLElement)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!anchor) {
        return
      }
      const href = anchor.getAttribute('href')
      if (!href) {
        return
      }
      if (onLinkClick(href)) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    el.addEventListener('click', handler, true)
    return () => el.removeEventListener('click', handler, true)
  }, [onLinkClick])

  const handleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!focusComposerOnClick || readOnly) {
      return
    }
    const target = event.target as HTMLElement | null
    if (target?.closest(INTERACTIVE)) {
      return
    }
    if (window.getSelection()?.isCollapsed === false) {
      return
    }
    composerRef.current?.focus()
  }

  return (
    <SessionPanelProviders
      client={client}
      pictureVersion={presence.pictureVersion}
      fileLinks={fileLinks}
      loadFullResult={loadFullResult}
      shellActions={shellActions}
      toolTitles={state.toolTitles}
      resultImages={resultImages}
      attachmentImages={attachmentImages}
    >
      <div
        ref={panelRef}
        data-slot="session-panel"
        data-experience={experience ? '' : undefined}
        onClick={handleClick}
        className={cn('relative flex h-full min-h-0 flex-col overflow-hidden bg-bg', className)}
        style={
          {
            paddingRight: split.width,
            '--wd-font-size': fontSize !== undefined ? `${Math.round(fontSize)}px` : undefined,
          } as React.CSSProperties
        }
      >
        <ImageViewerProvider>
          {headerTakesActions ? header({ actions: menu }) : header}
          {statusPlacement === 'top' ? statusBar : null}
          {protocolMismatch !== undefined ? (
            <Notice level="warning">
              Server speaks protocol v{protocolMismatch}, this build renders v{PROTOCOL_VERSION}. Some events may not render.
            </Notice>
          ) : null}
          {past ? <PastBanner view={past} onGoToCurrent={onGoToCurrent} /> : null}
          {protocolError ? (
            <Notice level="error" onDismiss={() => setProtocolError(undefined)}>
              {protocolError}
            </Notice>
          ) : null}
          {framedShellId === undefined && subagentId === undefined && !readOnly ? (
            <FleetStrip fleet={fleet} peerRows={peerRows} onOpen={onOpenSession} onRetry={retryStart} {...cell} />
          ) : null}
          {framedShellId !== undefined ? (
            <ShellStrip
              shell={framedShell}
              label={framedShellLabel}
              onBack={leaveShell}
              onKill={() => void killShell(framedShellId)}
              onAgentWrite={agentWrite ? (enabled) => void agentWrite(framedShellId, enabled) : undefined}
              onKeepAwake={(enabled) => void setShellKeepAwake(framedShellId, enabled)}
              {...cell}
            />
          ) : null}
          {framedShellId === undefined && subagentId !== undefined ? (
            <SubagentStrip task={subagentTask} items={subagentFrameItems} label={subagentFallbackLabel} onBack={leaveSubagent} {...cell} />
          ) : null}
          {framedShellId !== undefined ? (
            <ShellTerminal key={framedShellId} handle={handle} shellId={framedShellId} onOpenUrl={onLinkClick} fontSize={cell.fontSize} />
          ) : (
            <BookmarkProvider value={bookmarkHandle}>
              <TaskControlProvider value={taskControl}>
                <DrawnMarksProvider value={experience}>
                  <LiveThoughtsProvider state={state}>
                    <SpeakerProvider
                      self={cast.self.name}
                      headings={experience && subagentId === undefined}
                      name={experience ? agentName : undefined}
                    >
                      <Transcript
                        key={subagentId ?? 'session'}
                        lane={experience ? lane : undefined}
                        workingRow={!experience}
                        keepAuthors={experience}
                        widgets={widgets}
                        state={state}
                        fileUrl={fileUrl}
                        attachmentUrl={attachmentUrl}
                        canBrowseFiles={hostFiles.available}
                        sessionNames={peers.names}
                        hostImage={hostImage}
                        {...cell}
                        affordances={affordances}
                        stickyPrompt={stickyPrompt}
                        hideThinking={hideThinking}
                        scrubber={scrubber}
                        bookmarks={bookmarks}
                        replaying={replaying}
                        catchUp={catchUp && newCount > 0 ? { from: catchUpStart, since: catchUp.since } : undefined}
                        reveal={frameReturnReveal ?? reveal}
                        frame={subagentId === undefined ? undefined : { parentToolUseId: subagentId }}
                        onOpenSubagent={enterSubagent}
                        emptyState={emptyState}
                        jumpToRecapRef={jumpToRecap}
                        repinRef={repinTranscript}
                        you={you}
                      />
                    </SpeakerProvider>
                  </LiveThoughtsProvider>
                </DrawnMarksProvider>
              </TaskControlProvider>
            </BookmarkProvider>
          )}
          {catchUp && newCount > 0 && !replaying && subagentId === undefined && framedShellId === undefined ? (
            <CatchUpBanner count={newCount} since={catchUp.since} onJump={() => jumpToRecap.current?.()} onDismiss={dismissCatchUp} />
          ) : null}
          {split.divider}
          {questions ? (
            <ParkedQuestions
              width={split.width}
              key={sessionId}
              open={questions}
              blocking={blocking}
              minimized={minimized}
              buttonElsewhere={experience && composing}
              onReopen={() => setMinimized(false)}
              sending={sendingAnswer}
              disabled={connection !== 'live' || replaying}
              onMinimize={() => setMinimized(true)}
              onAnswer={(id, answer) => {
                setSendingAnswer(id)
                answerQuestion(id, answer)
              }}
              {...cell}
              affordances={affordances}
            />
          ) : null}
          {blocking ? (
            <ApprovalPrompts
              width={split.width}
              requests={state.pendingApprovals}
              {...cell}
              affordances={affordances}
              hostPrompts={approvalPrompts}
              card={experience ? { askedAt } : undefined}
              onApprove={approve}
              onDeny={deny}
            />
          ) : null}
          {composing ? (
            <>
              {experience ? (
                <TerminalSurface {...cell} affordances={false}>
                  <LiveBar
                    status={liveStatus}
                    cast={cast}
                    right={
                      company || questionsButton ? (
                        <>
                          {company ? <LivePresence viewers={presence.viewers} typing={presence.typing} selfKey={presence.selfKey} /> : null}
                          {questionsButton}
                        </>
                      ) : undefined
                    }
                  />
                </TerminalSurface>
              ) : null}
              <Composer
                ref={composerRef}
                onSend={stableSend}
                onSendNow={runningForeground ? stableSendNow : undefined}
                onInterrupt={interrupt}
                busy={busy}
                disabled={ended || !sessionId}
                commands={capabilities.slashCommands ? state.commands : undefined}
                skills={capabilities.skillsList ? state.skills : undefined}
                clientCommands={clientCommands}
                attachments={attachments}
                draft={draft}
                onDraftLength={experience && presenceFocused !== undefined ? presence.draftChanged : undefined}
                onSearchFiles={hostFiles.available ? searchComposerFiles : undefined}
                peers={peers.peers}
                peerRows={peerRows}
                onShellCommand={shell ? runShell : undefined}
                toolbar={controlsExternal ? undefined : sessionControls}
                {...cell}
                affordances={affordances}
              />
            </>
          ) : null}
          {statusPlacement === 'bottom' ? statusBar : null}

          {!external ? (
            <>
              <SessionInfoDialog state={state} client={client} sessionId={sessionId} {...dialog('info')} />
              <ContextDialog usage={state.contextUsage} engine={state.engine ?? 'claude'} {...dialog('context')} />
              <UsageDialog
                usesSetupToken={usesSetupToken}
                rateLimits={windows}
                subscriptionType={state.subscriptionType}
                engine={state.engine ?? 'claude'}
                totalCostUsd={state.totalCostUsd}
                costUsd={state.costUsd}
                usageByModel={state.usageByModel}
                pricing={pricing}
                spend={profileSpend}
                updatedAt={usageUpdatedAt}
                {...dialog('usage')}
              />
              <McpDialog
                client={client}
                sessionId={sessionId}
                canManageServers={capabilities.mcpServerActions}
                onOpenUrl={onLinkClick}
                {...dialog('mcp')}
              />
              <SkillsDialog
                skills={state.skills}
                {...dialog('skills')}
                onUse={(skill) => composerRef.current?.insertText(skillPrompt(skill))}
              />
              <HostFilesDialog client={client} cwd={state.cwd} {...dialog('files')} />
            </>
          ) : null}
        </ImageViewerProvider>
      </div>
    </SessionPanelProviders>
  )
}

type CatchUpBannerProps = { count: number; since: number | undefined; onJump: () => void; onDismiss: () => void }

function CatchUpBanner({ count, since, onJump, onDismiss }: CatchUpBannerProps) {
  return (
    <div className="px-3 pb-1">
      <div
        data-slot="catch-up"
        className="mx-auto flex w-full max-w-[var(--wd-transcript-max-width)] items-center gap-2 text-label text-fg-3"
      >
        <span aria-hidden className="select-none text-fg-3">
          ※
        </span>
        <span className="min-w-0 flex-1 truncate">
          {count} new {count === 1 ? 'row' : 'rows'}
          {since !== undefined ? ` since you were last here` : ''}
        </span>
        <button type="button" onClick={onJump} className="shrink-0 underline-offset-2 hover:text-fg-1 hover:underline">
          jump
        </button>
        <button type="button" onClick={onDismiss} className="shrink-0 underline-offset-2 hover:text-fg-1 hover:underline">
          dismiss
        </button>
      </div>
    </div>
  )
}

function sameVitals(a: SessionVitals, b: SessionVitals): boolean {
  return (Object.keys(b) as (keyof SessionVitals)[]).every((key) => Object.is(a[key], b[key]))
}

function Notice({ level, onDismiss, children }: { level: 'warning' | 'error'; onDismiss?: () => void; children: ReactNode }) {
  return (
    <div className="px-3 pt-2">
      <div
        role="alert"
        className={cn(
          'mx-auto flex w-full max-w-[var(--wd-transcript-max-width)] items-start gap-2 rounded-md border px-3 py-2 text-body-sm',
          level === 'error' ? 'border-danger/40 bg-danger-bg text-danger' : 'border-warning/40 bg-warning-bg text-warning',
        )}
      >
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 break-words">{children}</span>
        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss"
            className="shrink-0 opacity-70 transition-opacity hover:opacity-100"
          >
            <X className="size-3.5" />
          </button>
        ) : null}
      </div>
    </div>
  )
}
