import * as vscode from 'vscode'
import type { ProjectEntry, SessionInfo } from '@workerdeck/protocol'
import { wakeHolders, wakeSummary } from '@workerdeck/protocol'
import type { GatewayHost, HostStore } from './hosts.ts'
import { apiUrl } from './hosts.ts'
import { forgetLocality, isLocalHostCached, keepAwakeCached, refreshLocality } from './machine.ts'
import { PictureSync } from './person-picture.ts'
import { probeFailure } from './gateway.ts'
import { HostSnapshots } from './host-snapshots.ts'
import type { GatewayRow } from './host/status-item.ts'
import type { WorkerDeckClient } from '@workerdeck/client'
import type { SidebarState, WireHost, WireMesh } from './bridge-protocol.ts'
import { workspaceScope } from './workspace-scope.ts'

type HostSnapshot = { probe: 'connected'; sessions: SessionInfo[]; projects: ProjectEntry[] } | { probe: 'unauthorized' } | { probe: 'unreachable' }

// `refused`: the key may not read the mesh (401/403), so nothing asks again until the read is forgotten.
type MeshRead = { at: number; mesh?: WireMesh; loading?: true; refused?: true }

const POLL_IDLE_MS = 5000
const POLL_BUSY_MS = 1200
const MESH_REFRESH_MS = 5000

export class SessionsModel implements vscode.Disposable {
  readonly #pictures = new PictureSync()
  #pictureChanges = new Set<string>()
  readonly #store: HostStore
  readonly #onDidChange = new vscode.EventEmitter<void>()
  readonly onDidChange = this.#onDidChange.event
  readonly #snapshots: HostSnapshots<HostSnapshot>
  #selected: SidebarState['selected']
  #folderScope: SidebarState['folderScope']
  #timer: NodeJS.Timeout | undefined
  #timerMs: number | undefined
  readonly #watchers = new Set<string>()
  #nudge: NodeJS.Timeout | undefined
  readonly #folders: vscode.Disposable

  #unseen: ((sessions: SidebarState['sessions']) => Record<string, number>) | undefined
  #open: Record<string, 'editor'> = {}
  readonly #mesh = new Map<string, MeshRead>()

  constructor(store: HostStore) {
    this.#store = store
    this.#snapshots = new HostSnapshots(store, {
      load: (host, client) => this.#snapshotOf(host, client),
      silent: { probe: 'unreachable' },
      landed: () => this.#onDidChange.fire(),
      forget: (hostId) => {
        forgetLocality(hostId)
        this.#mesh.delete(hostId)
      },
    })
    store.onDidChange(() => {
      this.#mesh.clear()
      void this.refresh()
    })
    this.#folders = vscode.workspace.onDidChangeWorkspaceFolders(() => this.#onDidChange.fire())
  }

  setFolderScope(scope: SidebarState['folderScope']): void {
    if (scope?.hostId === this.#folderScope?.hostId && scope?.worktree === this.#folderScope?.worktree) {
      return
    }
    this.#folderScope = scope
    this.#onDidChange.fire()
  }

  setSelected(selected: SidebarState['selected']): void {
    this.#selected = selected
    this.#onDidChange.fire()
  }

  setOpen(open: Record<string, 'editor'>): void {
    const before = Object.keys(this.#open).sort().join('\n')
    const after = Object.keys(open).sort().join('\n')
    if (before === after) {
      return
    }
    this.#open = open
    this.#onDidChange.fire()
  }

  setSelectedSubagent(toolUseId: string | undefined): void {
    if (!this.#selected) {
      return
    }
    if (this.#selected.subagentToolUseId === toolUseId) {
      return
    }
    this.#selected = { ...this.#selected, subagentToolUseId: toolUseId }
    this.#onDidChange.fire()
  }

  setSelectedShell(shellId: string | undefined): void {
    if (!this.#selected) {
      return
    }
    if (this.#selected.shellId === shellId) {
      return
    }
    this.#selected = { ...this.#selected, shellId }
    this.#onDidChange.fire()
  }

  setWatching(key: string, watching: boolean): void {
    const before = this.#watchers.size
    if (watching) {
      this.#watchers.add(key)
    } else {
      this.#watchers.delete(key)
    }
    if (this.#watchers.size > 0 && before === 0) {
      this.#startPolling()
    } else if (this.#watchers.size === 0 && before > 0) {
      this.#stopPolling()
    }
  }

  #startPolling(): void {
    if (this.#timer) {
      return
    }
    this.#retime()
    void this.refresh()
  }

  #stopPolling(): void {
    if (this.#timer) {
      clearInterval(this.#timer)
    }
    this.#timer = undefined
    this.#timerMs = undefined
  }

  #retime(): void {
    const wanted = this.#busy() ? POLL_BUSY_MS : POLL_IDLE_MS
    if (this.#timer && this.#timerMs === wanted) {
      return
    }
    if (this.#timer) {
      clearInterval(this.#timer)
    }
    this.#timerMs = wanted
    this.#timer = setInterval(() => void this.refresh(), wanted)
  }

  #busy(): boolean {
    for (const snap of this.#snapshots.values()) {
      if (snap.probe !== 'connected') {
        continue
      }
      for (const s of snap.sessions) {
        if (s.status === 'running' || s.status === 'starting') {
          return true
        }
        if (s.pendingPermissionCount > 0 || s.status === 'awaiting_approval') {
          return true
        }
      }
    }
    return false
  }

  nudge(): void {
    if (!this.#timer || this.#nudge) {
      return
    }
    this.#nudge = setTimeout(() => {
      this.#nudge = undefined
      void this.refresh()
    }, 150)
  }

  pictureChanged(): void {
    this.#pictureChanges = new Set(this.#store.all().map((host) => host.id))
    void this.refresh()
  }

  async refresh(): Promise<void> {
    await this.#snapshots.refresh()
    this.#onDidChange.fire()
    if (this.#timer) {
      this.#retime()
    }
  }

  async #snapshotOf(host: GatewayHost, client: WorkerDeckClient | undefined): Promise<HostSnapshot> {
    if (!client) {
      return { probe: 'unreachable' }
    }
    try {
      const { sessions, projects } = await client.listSessionsAndProjects()
      sessions.sort((a, b) => (b.lastActivityAt ?? b.createdAt) - (a.lastActivityAt ?? a.createdAt))
      // Warms the cache the sidebar reads synchronously; a reachable gateway is the only one
      // that can answer, and a failure just leaves the previous answer standing.
      void refreshLocality(this.#store, host)
      const path = vscode.workspace.getConfiguration('workerdeck').inspect<string>('personPicture')?.globalValue
      if (this.#pictureChanges.delete(host.id) || path !== undefined) {
        void this.#pictures.connected(client, path?.trim() ?? '', (message) => {
          void vscode.window.showWarningMessage(`WorkerDeck profile picture (${host.name}): ${message}`)
        })
      }
      this.#readMesh(host.id, client)
      return { probe: 'connected', sessions, projects }
    } catch (err) {
      this.#pictures.disconnected(client)
      return { probe: probeFailure(err) }
    }
  }

  // Beside the session poll, never in it: the gateway's fan-out may wait on a slow pair. Read at most every
  // MESH_REFRESH_MS. A gateway without the mesh routes reports none; one that did not answer keeps its last good
  // answer, so a blip does not break up its teams. A key that may not read the mesh is not asked again until the
  // store changes (a new key) or the window reloads.
  #readMesh(hostId: string, client: WorkerDeckClient): void {
    const last = this.#mesh.get(hostId)
    if (last && (last.loading || last.refused || Date.now() - last.at < MESH_REFRESH_MS)) {
      return
    }
    const read: MeshRead = { at: Date.now(), mesh: last?.mesh, loading: true }
    this.#mesh.set(hostId, read)
    void Promise.all([client.meshPairs(), client.meshRows()])
      .then(
        ([own, reported]): MeshRead => ({ at: Date.now(), mesh: { gatewayId: own.gatewayId, pairs: own.pairs, rows: reported.rows } }),
        (err: unknown): MeshRead => {
          const status = (err as { status?: unknown }).status
          if (status === 401 || status === 403) {
            return { at: Date.now(), refused: true }
          }
          return { at: Date.now(), mesh: typeof status === 'number' && status < 500 ? undefined : read.mesh }
        },
      )
      .then((next) => {
        if (this.#mesh.get(hostId) !== read) {
          return
        }
        const changed = JSON.stringify(next.mesh) !== JSON.stringify(read.mesh)
        this.#mesh.set(hostId, next)
        if (changed) {
          this.#onDidChange.fire()
        }
      })
  }

  // Forgets the cached read, so the next refresh asks again: a pair made or dropped shows at once.
  meshChanged(): void {
    this.#mesh.clear()
  }

  meshOf(hostId: string): WireMesh | undefined {
    return this.#mesh.get(hostId)?.mesh
  }

  sessionsOf(hostId: string): SessionInfo[] {
    const snap = this.#snapshots.get(hostId)
    return snap?.probe === 'connected' ? snap.sessions : []
  }

  // Every gateway that exists right now, which includes Host Mode’s own: the supervisor
  // registers `This machine` while it serves and unregisters it when it stops, so a stopped host is
  // absent from both halves rather than sitting in the denominator as a permanent miss.
  gatewayRows(): GatewayRow[] {
    return this.#store.all().map((host) => {
      const snap = this.#snapshots.get(host.id)
      const probe = snap?.probe ?? 'pending'
      const keepAwake = snap?.probe === 'connected' && keepAwakeCached(host)
      const awake = keepAwake ? wakeSummary(wakeHolders(snap.sessions), host.name, keepAwake === 'always') : undefined
      return { name: host.name, probe, ...(awake ? { awake } : {}) }
    })
  }

  attentionCount(): number {
    let waiting = 0
    for (const snap of this.#snapshots.values()) {
      if (snap.probe !== 'connected') {
        continue
      }
      for (const s of snap.sessions) {
        if (s.pendingPermissionCount > 0 || s.status === 'awaiting_approval') {
          waiting += 1
        }
      }
    }
    return waiting
  }

  sidebarState(): SidebarState {
    const scope = workspaceScope()
    const hosts: WireHost[] = []
    const sessions: SidebarState['sessions'] = {}
    const projects: NonNullable<SidebarState['projects']> = {}
    const mesh: NonNullable<SidebarState['mesh']> = {}
    for (const host of this.#store.all()) {
      const base = apiUrl(host)
      if (!base) {
        continue
      }
      const snap = this.#snapshots.get(host.id)
      const local = isLocalHostCached(host)
      const folder = scope?.roots.find((r) => (r.hostId ? r.hostId.toLowerCase() === host.id.toLowerCase() : local))?.path
      hosts.push({
        id: host.id,
        name: host.name,
        baseUrl: base,
        rawUrl: host.baseUrl,
        local,
        probe: snap?.probe ?? 'pending',
        cwdSuggestion: folder ?? this.sessionsOf(host.id)[0]?.cwd,
        ...(host.managed ? { managed: true } : {}),
      })
      if (snap?.probe === 'connected') {
        sessions[host.id] = snap.sessions
        projects[host.id] = snap.projects
        const own = this.#mesh.get(host.id)?.mesh
        if (own) {
          mesh[host.id] = own
        }
      }
    }
    return { hosts, sessions, projects, mesh, selected: this.#selected, folderScope: this.#folderScope, scope, unseen: this.#unseen?.(sessions), open: this.#open }
  }

  setUnseenProvider(provider: (sessions: SidebarState['sessions']) => Record<string, number>): void {
    this.#unseen = provider
  }

  hostOf(hostId: string): GatewayHost | undefined {
    return this.#store.get(hostId)
  }

  dispose(): void {
    if (this.#nudge) {
      clearTimeout(this.#nudge)
    }
    this.#stopPolling()
    this.#folders.dispose()
    this.#snapshots.dispose()
    this.#onDidChange.dispose()
  }
}
