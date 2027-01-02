import { sessionState } from '@workerdeck/protocol'
import * as vscode from 'vscode'
import { hostCommands, pickCommand, registerCommands, sessionCommands, viewCommands } from './commands.ts'
import { startDevReload } from './dev-reload.ts'
import { WorkerdeckFileSystem } from './fsp.ts'
import { AgentSettingsFileSystem } from './agent-settings.ts'
import { FilesViewProvider, type FolderScope } from './files-view.ts'
import { agentFolder } from './folder-scope.ts'
import { clientFor } from './gateway.ts'
import { GatewaysViewProvider } from './gateways-view.ts'
import { SearchViewProvider } from './search-view.ts'
import { AgentFaceIcons, peerRowsOf } from './agent-faces.ts'
import { addGateway, editGateway, type GatewayFlowDeps } from './new-gateway.ts'
import { HostStore } from './hosts.ts'
import { setTranscriptDir } from './transcript-files.ts'
import { CustomPanels } from './custom-panels.ts'
import { Widgets } from './widgets.ts'
import { panelCalls } from './panel-calls.ts'
import { createAgent, createProject, type NewAgentDeps } from './new-agent.ts'
import { showPastAgents } from './conversations.ts'
import { SessionPanelView } from './panel.ts'
import type { PanelDelegate } from './panel-view.ts'
import { SessionEditorTab, sessionTitle } from './session-tab.ts'
import { SurfaceRegistry } from './surfaces.ts'
import type { AnySurface, SessionRef, SurfaceDelegate } from './session-surface.ts'
import type { SelectOptions, SidebarDelegate } from './sidebar.ts'
import type { SurfaceState } from './bridge-protocol.ts'
import { openProfilesInDashboard } from './profiles.ts'
import { ProfilesModel } from './profiles-model.ts'
import { ProfilesViewProvider } from './profiles-view.ts'
import { SectionViewProvider, type SectionKind } from './section-view.ts'
import { HostStatusItem } from './host/status-item.ts'
import { HostSupervisor } from './host/supervisor.ts'
import { HOST_SECTION, needsRestart, readHostSettings } from './host/settings.ts'
import { SessionsModel } from './sessions-model.ts'
import { SidebarProvider } from './sidebar.ts'
import { SessionStatusBar, SubagentStatusItem, ThinkingStatusItem, UnreadStatusItem, badgeEnabled } from './status-bar.ts'
import { showMyPresence, showThinking, transcriptExperience } from './webview-html.ts'
import { syncPresence } from './presence-focus.ts'
import { catchUpFrom, createWatermarks, unseenCount } from './watermarks.ts'

const SECTION_VIEWS: Record<SectionKind, string> = {
  info: 'workerdeck.sessionInfo',
  context: 'workerdeck.context',
  usage: 'workerdeck.usage',
  mcp: 'workerdeck.mcp',
}

const HAS_SESSION_KEY = 'workerdeck.hasSession'
const PANEL_HAS_SESSION_KEY = 'workerdeck.panelHasSession'

const UNREAD_WATCHER = 'workerdeck.statusBar.unread'

const ACTIVE_SESSION_KEY = 'workerdeck.activeSession'

export function activate(context: vscode.ExtensionContext): void {
  const store = new HostStore(context)
  setTranscriptDir(vscode.Uri.joinPath(context.globalStorageUri, 'transcripts').fsPath)
  const model = new SessionsModel(store)
  const fs = new WorkerdeckFileSystem(store)
  const files = new FilesViewProvider(context.extensionUri, store, fs)
  const search = new SearchViewProvider(context.extensionUri, store, files)

  const statusBar = new SessionStatusBar()
  const unread = new UnreadStatusItem()
  const subagents = new SubagentStatusItem()
  const thinking = new ThinkingStatusItem(showThinking)
  const watermarks = createWatermarks(context)
  const syncUnreadWatcher = () => model.setWatching(UNREAD_WATCHER, badgeEnabled('unread') || badgeEnabled('subagents'))
  syncUnreadWatcher()

  const infoOf = (hostId: string, sessionId: string) => model.sessionsOf(hostId).find((s) => s.id === sessionId)
  const titleOf = (hostId: string, sessionId: string) => sessionTitle(infoOf(hostId, sessionId), sessionId)
  const faceIcons = new AgentFaceIcons(context.globalStorageUri)
  const sessionRef = (hostId: string, sessionId: string, cwd?: string, conversation?: number): SessionRef | undefined => {
    const host = store.get(hostId)
    if (!host) {
      return undefined
    }
    const info = infoOf(hostId, sessionId)
    const past = conversation === undefined || conversation === info?.conversation ? undefined : conversation
    return { host, sessionId, cwd: cwd ?? info?.cwd, ...(past === undefined ? {} : { conversation: past }) }
  }
  const tabTitle = (ref: SessionRef) => {
    const title = titleOf(ref.host.id, ref.sessionId)
    return ref.conversation === undefined ? title : `${title} · conversation ${ref.conversation}`
  }

  const markSeen = (surface: AnySurface, force = false) => {
    const session = surface.session
    if (!session || session.conversation !== undefined || (!surface.visible && !force)) {
      return
    }
    const info = infoOf(session.host.id, session.sessionId)
    const shown = surface.vitals?.conversation
    // The counters are lifetime: a record from after a cut the panel has not drawn counts what it never showed.
    const behind = shown !== undefined && info?.conversation !== undefined && info.conversation !== shown
    const moved = watermarks.mark(session.host.id, session.sessionId, {
      itemCount: surface.vitals?.itemCount,
      conversation: shown,
      ...(behind ? {} : { activity: info?.activityCount, prose: info?.proseCount }),
    })
    if (moved) {
      sidebar.refreshUnread()
    }
  }
  const markAllSeen = () => {
    for (const surface of registry.all()) {
      markSeen(surface)
    }
  }

  const feed = {
    state: () => model.sidebarState(),
    vitals: () => registry.focused.vitals,
  }
  const sections = Object.fromEntries(
    (Object.keys(SECTION_VIEWS) as SectionKind[]).map((kind) => [kind, new SectionViewProvider(context.extensionUri, store, kind, feed)]),
  ) as Record<SectionKind, SectionViewProvider>
  const pushSections = () => {
    for (const provider of Object.values(sections)) {
      provider.push()
    }
  }
  const gatewayFlow: GatewayFlowDeps = { store, refresh: () => model.refresh() }
  const profilesModel = new ProfilesModel(store)
  const profiles = new ProfilesViewProvider(context.extensionUri, profilesModel, {
    refresh: () => profilesModel.refresh(),
    openDashboard: (hostId) => openProfilesInDashboard(store.all(), hostId),
  })
  profilesModel.onDidChange(() => profiles.push())
  const gateways = new GatewaysViewProvider(context.extensionUri, store, {
    state: () => model.sidebarState(),
    refresh: () => model.refresh(),
    setWatching: (watching) => model.setWatching(GatewaysViewProvider.viewId, watching),
    edit: (hostId) => editGateway(gatewayFlow, hostId),
    meshChanged: () => {
      model.meshChanged()
      void model.refresh()
    },
    client: async (hostId) => {
      const host = store.get(hostId)
      return host && (await clientFor(store, host))
    },
  })
  model.onDidChange(() => gateways.push())

  model.onDidChange(() => pushSections())
  model.setUnseenProvider((sessions) => {
    const unseen: Record<string, number> = {}
    for (const [hostId, list] of Object.entries(sessions)) {
      for (const info of list) {
        const fresh = unseenCount(watermarks.get(hostId, info.id), info)
        if (fresh > 0) {
          unseen[`${hostId}:${info.id}`] = fresh
        }
      }
    }
    return unseen
  })
  model.onDidChange(() => markAllSeen())

  // Surfaces, the registry and the sidebar reference each other only through these delegates; construction order breaks the cycle.
  let sidebar: SidebarProvider
  let registry: SurfaceRegistry
  let widgets: Widgets
  const pushPresence = () => {
    // The surface delegate can ask before the registry exists.
    if (registry && transcriptExperience()) {
      syncPresence(registry.all(), registry.focused, { focused: vscode.window.state.focused, showMine: showMyPresence() })
    }
  }
  const lastStatus = new WeakMap<AnySurface, { status?: string; openQuestions?: number }>()
  const surfaceDelegate: SurfaceDelegate = {
    openPanel: async (surface, p) => {
      registry.setFocused(surface)
      if (p === 'skills') {
        await pickCommand(surface)
        return
      }
      if (p === 'files') {
        await vscode.commands.executeCommand(`${FilesViewProvider.viewId}.focus`)
        return
      }
      if (p === 'tasks') {
        await vscode.commands.executeCommand(`${SidebarProvider.viewId}.focus`)
        return
      }
      await vscode.commands.executeCommand(`${SECTION_VIEWS[p]}.focus`)
    },
    vitals: (surface) => {
      const { status, openQuestions } = surface.vitals ?? {}
      const last = lastStatus.get(surface)
      if (status !== last?.status || openQuestions !== last?.openQuestions) {
        lastStatus.set(surface, { status, openQuestions })
        model.nudge()
        if (status !== last?.status && surface === registry.focused) {
          files.refresh()
        }
      }
      markSeen(surface)
      if (surface === registry.focused) {
        pushSections()
        pushStatusBar()
      }
    },
    subagent: (surface) => {
      if (surface === registry.focused) {
        model.setSelectedSubagent(surface.subagentToolUseId)
      }
    },
    shell: (surface) => {
      if (surface === registry.focused) {
        model.setSelectedShell(surface.shellId)
      }
    },
    unseen: (hostId, sessionId) => catchUpFrom(watermarks.get(hostId, sessionId)),
    visibilityChanged: (surface) => {
      pushPresence()
      markSeen(surface)
      // The mark is written from the last poll, so refresh and mark once more - with `force`, the surface being already hidden.
      void model.refresh().then(() => markSeen(surface, true))
    },
    focused: (surface) => registry.setFocused(surface),
    openSession: (surface, sessionId) => {
      const shown = surface.session
      if (shown) {
        void selectSession(shown.host.id, sessionId)
      }
    },
    peerRows: (hostId) => peerRowsOf(hostId, model.sessionsOf(hostId)),
    presenceChanged: () => pushPresence(),
    widgets: () => widgets,
    projectFolder: (session) => agentFolder(session.cwd, infoOf(session.host.id, session.sessionId))?.folder,
    showFolder: async (session, folder) => {
      syncFolderScope()
      pickedScope = { host: session.host, folder }
      syncFolderScope()
      await vscode.commands.executeCommand(`${FilesViewProvider.viewId}.focus`)
    },
  }
  const panel = new SessionPanelView(context.extensionUri, store, {
    ...surfaceDelegate,
    focusHeld: async (held) => {
      const tab = registry.tabFor(held.host.id, held.sessionId)
      if (tab) {
        await tab.focus()
        registry.setFocused(tab)
      }
    },
    sessionChanged: (session) => {
      void context.workspaceState.update(
        ACTIVE_SESSION_KEY,
        session ? { hostId: session.host.id, sessionId: session.sessionId, cwd: session.cwd } : undefined,
      )
      registry.changed()
    },
  })
  registry = new SurfaceRegistry(panel)
  const tabDelegate = {
    ...surfaceDelegate,
    closed: (tab: SessionEditorTab) => {
      registry.remove(tab)
      const session = tab.session
      // Closing the tab hands the session back to a panel still waiting on it; a panel that moved on keeps its own.
      if (session && session.conversation === undefined && panel.heldSession && sameRef(panel.heldSession, session)) {
        void panel.show(session, { quiet: true })
      }
    },
  }
  const closeTab = (tab: SessionEditorTab) => {
    tab.dispose()
    registry.remove(tab)
  }
  const openTab = (ref: SessionRef, column: vscode.ViewColumn, focus: boolean): SessionEditorTab => {
    const title = tabTitle(ref)
    if (panel.holds(ref.host.id, ref.sessionId, ref.conversation)) {
      panel.hold(ref, title)
    }
    const tab = SessionEditorTab.create(context.extensionUri, store, tabDelegate, ref, title, column, focus)
    syncTab(tab)
    registry.add(tab)
    return tab
  }
  const syncTab = (tab: SessionEditorTab) => {
    const session = tab.session
    const info = session && infoOf(session.host.id, session.sessionId)
    if (!info) {
      return
    }
    tab.setTitle(tabTitle(session))
    tab.setState(session.conversation === undefined ? sessionState(info) : 'ended')
    tab.setAvatar(faceIcons.iconFor(info))
  }
  const moveToPanel = async (tab: SessionEditorTab) => {
    const session = tab.session
    if (session?.conversation !== undefined) {
      return
    }
    closeTab(tab)
    if (session) {
      await panel.show(session, { focus: true })
      registry.setFocused(panel)
    }
  }

  const pushStatusBar = () => {
    const surface = registry.focused
    const session = surface.session
    if (!session) {
      statusBar.update(undefined, undefined)
      return
    }
    const info = infoOf(session.host.id, session.sessionId)
    statusBar.update(
      {
        title: info?.title ?? session.sessionId.slice(0, 8),
        hostName: session.host.name,
        cost: info?.costUsd ?? info?.totalCostUsd,
        asleep: info?.engineAsleep === true,
      },
      surface.vitals,
    )
  }
  const syncSelected = () => {
    const surface = registry.focused
    const session = surface.session
    model.setSelected(
      session
        ? { hostId: session.host.id, sessionId: session.sessionId, subagentToolUseId: surface.subagentToolUseId, shellId: surface.shellId }
        : undefined,
    )
  }
  let agentScopeKey: string | undefined
  let pickedScope: (FolderScope & { worktree?: string }) | undefined
  const syncFolderScope = () => {
    const session = registry.focused.session
    const agent = session && agentFolder(session.cwd, infoOf(session.host.id, session.sessionId))
    const key = session && agent && `${session.host.id}\n${session.sessionId}\n${agent.folder}\n${agent.reveal ?? ''}`
    if (key !== agentScopeKey) {
      agentScopeKey = key
      pickedScope = undefined
    }
    if (pickedScope) {
      void files.setScope(pickedScope)
      model.setFolderScope(pickedScope.worktree ? { hostId: pickedScope.host.id, worktree: pickedScope.worktree } : undefined)
      return
    }
    void files.setScope(session && agent ? { host: session.host, folder: agent.folder, reveal: agent.reveal } : undefined)
    model.setFolderScope(session && agent?.worktree ? { hostId: session.host.id, worktree: agent.worktree } : undefined)
  }
  const scopeWorktree = (hostId: string, worktree: string, folder: string) => {
    const host = store.get(hostId)
    if (!host) {
      return
    }
    pickedScope = { host, folder, worktree }
    syncFolderScope()
  }
  const selectSession = async (hostId: string, sessionId: string, options: SelectOptions = {}) => {
    pickedScope = undefined
    const ref = sessionRef(hostId, sessionId, undefined, options.conversation)
    if (!ref) {
      return
    }
    const composerFocus = !options.subagentToolUseId && !options.revealToolUseId && !options.shellId
    // The panel shows only current conversations, so a past one always takes a tab.
    const target = options.target ?? (ref.conversation === undefined ? undefined : 'editor')
    let surface: AnySurface
    const tab = registry.tabFor(hostId, sessionId, ref.conversation)
    if (tab) {
      if (options.target === 'editor-beside') {
        tab.show(vscode.ViewColumn.Beside)
      } else {
        tab.show()
      }
      if (composerFocus) {
        tab.focusComposer()
      }
      surface = tab
    } else if (target) {
      surface = openTab(ref, target === 'editor-beside' ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active, composerFocus)
    } else {
      await panel.show(ref, { focus: composerFocus })
      surface = panel
    }
    registry.setFocused(surface)
    syncFolderScope()
    if (options.subagentToolUseId) {
      surface.openSubagent(options.subagentToolUseId)
    } else if (options.revealToolUseId) {
      surface.reveal(options.revealToolUseId)
    } else if (options.shellId) {
      surface.openShell(options.shellId)
    }
  }
  const sidebarDelegate: SidebarDelegate = {
    selectSession,
    sessionDeleted: async (hostId, sessionId) => {
      for (const tab of registry.tabsOf(hostId, sessionId)) {
        closeTab(tab)
      }
      if (panel.holdsOrHeld(hostId, sessionId)) {
        await panel.show(undefined)
      }
    },
    surfaceOf: (hostId, sessionId) =>
      registry.tabFor(hostId, sessionId) ? 'editor' : panel.holds(hostId, sessionId) ? 'panel' : undefined,
    moveToPanel: async (hostId, sessionId) => {
      const tab = registry.tabFor(hostId, sessionId)
      if (tab) {
        await moveToPanel(tab)
      }
    },
    newAgent: (preset) => createAgent(agentFlow, preset),
    scopeWorktree,
    unread: (rows, waiting) => unread.update(rows, waiting),
    subagents: (running, sessions) => subagents.update(running, sessions),
  }
  sidebar = new SidebarProvider(context, context.extensionUri, store, model, sidebarDelegate)
  const archived = new SidebarProvider(context, context.extensionUri, store, model, sidebarDelegate, 'archived')

  const agentFlow: NewAgentDeps = {
    extensionUri: context.extensionUri,
    store,
    state: () => model.sidebarState(),
    refresh: () => model.refresh(),
    reveal: (hostId, sessionId) => selectSession(hostId, sessionId),
  }

  const calls = panelCalls({
    refresh: () => model.refresh(),
    openSession: (hostId, sessionId, target) => selectSession(hostId, sessionId, { target }),
    compose: (text) => {
      if (!registry.focused.session) {
        return false
      }
      registry.focused.insertComposerText(text)
      return true
    },
  })

  const panelDelegate: PanelDelegate = {
    extensionUri: context.extensionUri,
    store,
    state: () => model.sidebarState(),
    onDidChange: (run) =>
      vscode.Disposable.from(
        model.onDidChange(() => run()),
        registry.onDidChangeFocus(() => run()),
      ),
    setWatching: (key, watching) => model.setWatching(key, watching),
    calls,
  }
  widgets = new Widgets(panelDelegate)

  const syncContextKeys = () => {
    void vscode.commands.executeCommand('setContext', HAS_SESSION_KEY, registry.hasSession())
    void vscode.commands.executeCommand('setContext', PANEL_HAS_SESSION_KEY, panel.session !== undefined)
  }
  const syncSurfaces = () => {
    syncFolderScope()
    syncSelected()
    syncContextKeys()
    model.setOpen(registry.openMap())
    pushStatusBar()
    pushSections()
  }
  registry.onDidChange(() => {
    syncSurfaces()
    pushPresence()
  })
  registry.onDidChangeFocus(() => {
    syncSurfaces()
    pushPresence()
  })
  const pushPeerRows = () => {
    for (const surface of registry.all()) {
      surface.pushPeerRows()
    }
  }
  model.onDidChange(() => {
    syncFolderScope()
    for (const tab of registry.tabs()) {
      syncTab(tab)
    }
    const held = panel.heldSession
    if (held) {
      panel.retitleHeld(titleOf(held.host.id, held.sessionId))
    }
    pushStatusBar()
    pushPeerRows()
  })
  faceIcons.onDidChange(() => {
    for (const tab of registry.tabs()) {
      syncTab(tab)
    }
  })
  syncSurfaces()

  // Must stay after the registry subscribers above, so restoring feeds the status bar and the `when` keys the way selecting would.
  const remembered = context.workspaceState.get<SurfaceState>(ACTIVE_SESSION_KEY)
  if (remembered) {
    const ref = sessionRef(remembered.hostId, remembered.sessionId, remembered.cwd)
    if (ref) {
      panel.restore(ref)
    } else {
      void context.workspaceState.update(ACTIVE_SESSION_KEY, undefined)
    }
  }
  const hostStatus = new HostStatusItem(() => model.gatewayRows())
  // Host Mode runs the server where the workspace is. `extensionKind` alone cannot express that:
  // a local window has no remote extension host to be `Workspace` relative to, so it reports `UI`
  // and gating on `Workspace` refuses every ordinary window. The one host that must not start a
  // server is a UI-side copy while a remote is attached - there the workspace is the other machine.
  const uiSideOfRemote = vscode.env.remoteName !== undefined && context.extension.extensionKind === vscode.ExtensionKind.UI
  const hostSupervisor = uiSideOfRemote
    ? undefined
    : new HostSupervisor(context, store, { sessionsOf: (id) => model.sessionsOf(id), refresh: () => model.refresh() })
  if (hostSupervisor) {
    hostSupervisor.onDidChangeState((state) => hostStatus.update(state))
    hostStatus.update(hostSupervisor.state)
    void hostSupervisor.sync()
  }
  // The badge counts gateways, so it follows the model as well as the supervisor - and it renders
  // once here because a window with no supervisor (the UI side of a remote) still has gateways.
  model.onDidChange(() => hostStatus.render())
  hostStatus.render()
  const requireHost = (): HostSupervisor | undefined => {
    if (!hostSupervisor) {
      void vscode.window.showInformationMessage(
        `WorkerDeck: Host Mode runs where the workspace is - on ${vscode.env.remoteName ?? 'the remote'}, not in this local window.`,
      )
    }
    return hostSupervisor
  }

  void model.refresh()
  const devFolder = process.env.WD_FILES_DEV_FOLDER
  if (context.extensionMode === vscode.ExtensionMode.Development && devFolder) {
    files.showFolder(vscode.Uri.file(devFolder))
  }

  context.subscriptions.push(
    faceIcons,
    startDevReload(context, [
      { reloadWebview: () => registry.reloadAll() },
      sidebar,
      gateways,
      profiles,
      files,
      ...Object.values(sections),
    ]),
    vscode.window.onDidChangeWindowState(() => pushPresence()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration('workerdeck.fontSize') ||
        e.affectsConfiguration('workerdeck.fontFamily') ||
        e.affectsConfiguration('workerdeck.catchUpMode') ||
        e.affectsConfiguration('workerdeck.debug.attachTiming') ||
        e.affectsConfiguration('workerdeck.terminal') ||
        e.affectsConfiguration('workerdeck.transcript') ||
        e.affectsConfiguration('workerdeck.actionStyle') ||
        e.affectsConfiguration('editor.fontSize') ||
        e.affectsConfiguration('editor.lineHeight')
      ) {
        registry.reloadAll()
      }
      if (e.affectsConfiguration('workerdeck.transcript.experience')) {
        sidebar.reloadWebview()
        archived.reloadWebview()
      }
      if (e.affectsConfiguration('workerdeck.personPicture')) {
        model.pictureChanged()
      } else if (e.affectsConfiguration('workerdeck.person')) {
        void model.refresh()
      }
      if (e.affectsConfiguration('workerdeck.showMyPresence')) {
        pushPresence()
      }
      if (e.affectsConfiguration('workerdeck.showThinking')) {
        registry.pushThinking()
        thinking.render()
      }
      if (e.affectsConfiguration('workerdeck.statusBar.thinking')) {
        thinking.render()
      }
      if (e.affectsConfiguration(HOST_SECTION)) {
        hostStatus.render()
        if (needsRestart(e)) {
          hostSupervisor?.offerRestart()
        }
        void hostSupervisor?.sync()
      }
      if (e.affectsConfiguration('workerdeck.statusBar')) {
        statusBar.refresh()
        unread.render()
        subagents.render()
        syncUnreadWatcher()
      }
    }),
    model,
    profilesModel,
    registry,
    panel,
    sidebar,
    archived,
    gateways,
    profiles,
    fs,
    files,
    statusBar,
    unread,
    subagents,
    thinking,
    hostStatus,
    ...(hostSupervisor ? [hostSupervisor] : []),
    vscode.window.registerWebviewViewProvider(SidebarProvider.viewId, sidebar, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewViewProvider(SidebarProvider.archivedViewId, archived, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewViewProvider(GatewaysViewProvider.viewId, gateways),
    vscode.window.registerWebviewViewProvider(FilesViewProvider.viewId, files, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewViewProvider(ProfilesViewProvider.viewId, profiles),
    search,
    vscode.window.registerWebviewViewProvider(SearchViewProvider.viewId, search, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    ...Object.entries(sections).map(([kind, provider]) =>
      vscode.window.registerWebviewViewProvider(SECTION_VIEWS[kind as SectionKind], provider),
    ),
    ...Object.values(sections),
    vscode.window.registerWebviewViewProvider(SessionPanelView.viewId, panel, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    widgets,
    new CustomPanels(context, readHostSettings().stateDir, panelDelegate),
    vscode.window.registerWebviewPanelSerializer(SessionEditorTab.viewType, {
      deserializeWebviewPanel: async (webviewPanel, state: SurfaceState | undefined) => {
        const ref = state && sessionRef(state.hostId, state.sessionId, state.cwd, state.conversation)
        if (!ref || registry.tabFor(ref.host.id, ref.sessionId, ref.conversation)) {
          webviewPanel.dispose()
          return
        }
        const title = tabTitle(ref)
        if (panel.holds(ref.host.id, ref.sessionId, ref.conversation)) {
          panel.hold(ref, title)
        }
        registry.add(SessionEditorTab.restore(context.extensionUri, store, tabDelegate, webviewPanel, ref, title))
      },
    }),
    vscode.workspace.registerFileSystemProvider(WorkerdeckFileSystem.scheme, fs, {
      isCaseSensitive: true,
    }),
    vscode.workspace.registerFileSystemProvider(
      AgentSettingsFileSystem.scheme,
      new AgentSettingsFileSystem(store, (saved) => void sidebar.agentSaved(saved)),
      { isCaseSensitive: true },
    ),

    ...registerCommands(
      hostCommands({ extensionId: context.extension.id, supervisor: hostSupervisor, require: requireHost }),
      viewCommands({ sidebar }),
      sessionCommands({
        store,
        panel,
        registry,
        selectSession,
        moveToPanel,
        sleepSession: (hostId, sessionId) => sidebar.sleepSession(hostId, sessionId),
      }),
      {
        'workerdeck.toggleThinking': () => toggleThinking(),
        'workerdeck.profiles.openDashboard': () => openProfilesInDashboard(store.all()),
        'workerdeck.showProfiles': () => profiles.reveal(),
        'workerdeck.refreshProfiles': () => profilesModel.refresh(),
        'workerdeck.addGateway': () => addGateway(gatewayFlow),
        'workerdeck.showGateways': () => gateways.reveal(),
        'workerdeck.newProject': () => createProject(agentFlow),
        'workerdeck.pastAgents': () => showPastAgents({ store, selectSession }),
        'workerdeck.refreshSessions': () => model.refresh(),
      },
      files.commands(),
      gateways.commands(),
      search.commands(),
      { 'workerdeck.files.searchInFolder': (menu?: { webviewSection?: string; uri?: string }) => search.searchIn(files.folderFor(menu)) },
      sidebar.menuCommands(),
    ),
  )
}

function sameRef(a: SessionRef, b: SessionRef): boolean {
  return a.host.id === b.host.id && a.sessionId === b.sessionId && a.conversation === b.conversation
}

export function deactivate(): void {}

function toggleThinking(): Thenable<void> {
  const config = vscode.workspace.getConfiguration('workerdeck')
  const held = config.inspect<boolean>('showThinking')
  const target =
    held?.workspaceFolderValue !== undefined
      ? vscode.ConfigurationTarget.WorkspaceFolder
      : held?.workspaceValue !== undefined
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global
  return config.update('showThinking', !showThinking(), target)
}
