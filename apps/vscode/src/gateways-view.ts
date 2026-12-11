import * as vscode from 'vscode'
import type { WorkerDeckClient } from '@workerdeck/client'
import { parsePairingLink, type MeshPairsResponse } from '@workerdeck/protocol'
import type { GatewaysToHost, HostToGateways, SidebarState } from './bridge-protocol.ts'
import type { HostStore } from './hosts.ts'
import { WebviewViewHost } from './webview-host.ts'

export type GatewaysFeed = {
  state: () => SidebarState
  refresh: () => Promise<void>
  setWatching: (watching: boolean) => void
  edit: (hostId: string) => Promise<void>
  client: (hostId: string) => Promise<WorkerDeckClient | undefined>
  // A pair was made or dropped, or the gateway renamed: the session list reads its mesh again.
  meshChanged: () => void
}

type MenuContext = { hostId?: string; gatewayId?: string }

const MESH_REFRESH_MS = 5_000

export class GatewaysViewProvider extends WebviewViewHost<GatewaysToHost, HostToGateways> implements vscode.Disposable {
  static readonly viewId = 'workerdeck.gateways'

  readonly #store: HostStore
  readonly #feed: GatewaysFeed
  #mesh: Record<string, MeshPairsResponse> = {}
  #meshAt = 0
  #meshLoading = false

  protected readonly bundle = 'gateways.js'

  constructor(extensionUri: vscode.Uri, store: HostStore, feed: GatewaysFeed) {
    super(extensionUri)
    this.#store = store
    this.#feed = feed
  }

  protected override wire(view: vscode.WebviewView): void {
    view.onDidChangeVisibility(() => this.#feed.setWatching(view.visible))
    this.#feed.setWatching(view.visible)
  }

  protected override afterResolve(): void {
    this.push()
  }

  protected override onViewDisposed(): void {
    this.#feed.setWatching(false)
  }

  push(): void {
    const view = this.view
    if (!view) {
      return
    }
    const state = this.#feed.state()
    const connected = state.hosts.filter((h) => h.probe === 'connected').length
    view.description =
      state.hosts.length === 0 ? 'none' : connected === state.hosts.length ? String(connected) : `${connected}/${state.hosts.length}`
    if (view.visible && Date.now() - this.#meshAt >= MESH_REFRESH_MS) {
      void this.#refreshMesh()
    }
    if (!this.ready) {
      return
    }
    this.post({
      kind: 'wd-gateways',
      hosts: state.hosts,
      sessionCounts: Object.fromEntries(state.hosts.map((h) => [h.id, (state.sessions[h.id] ?? []).length])),
      mesh: this.#mesh,
    })
  }

  async reveal(): Promise<void> {
    await vscode.commands.executeCommand(`${GatewaysViewProvider.viewId}.focus`)
  }

  commands(): Record<string, (...args: never[]) => unknown> {
    return {
      'workerdeck.gateway.pair': (context?: MenuContext) => context?.hostId && this.#pair(context.hostId),
      'workerdeck.gateway.rename': (context?: MenuContext) => context?.hostId && this.#rename(context.hostId),
      'workerdeck.gateway.unpair': (context?: MenuContext) =>
        context?.hostId && context.gatewayId && this.#unpair(context.hostId, context.gatewayId),
    }
  }

  protected override onReady(): void {
    this.push()
  }

  protected override async onMessage(msg: GatewaysToHost): Promise<void> {
    switch (msg.kind) {
      case 'wd-edit-gateway': {
        // The add/edit flow is a native multi-step input, the same shape session creation has:
        // this view is a list and nothing else.
        return this.#feed.edit(msg.hostId)
      }
      case 'wd-remove-gateway': {
        return this.#remove(msg.hostId)
      }
      case 'wd-unpair-gateway': {
        return this.#unpair(msg.hostId, msg.gatewayId)
      }
    }
  }

  async #refreshMesh(): Promise<void> {
    if (this.#meshLoading) {
      return
    }
    this.#meshLoading = true
    this.#meshAt = Date.now()
    try {
      const hosts = this.#feed.state().hosts.filter((h) => h.probe === 'connected')
      const entries = await Promise.all(
        hosts.map(async (host): Promise<[string, MeshPairsResponse] | undefined> => {
          try {
            const client = await this.#feed.client(host.id)
            return client ? [host.id, await client.meshPairs()] : undefined
          } catch {
            return undefined
          }
        }),
      )
      const next = Object.fromEntries(entries.filter((entry) => entry !== undefined))
      const changed = JSON.stringify(next) !== JSON.stringify(this.#mesh)
      this.#mesh = next
      if (changed) {
        this.push()
      }
    } finally {
      this.#meshLoading = false
    }
  }

  async #afterMeshChange(): Promise<void> {
    this.#meshAt = 0
    this.#feed.meshChanged()
    await this.#refreshMesh()
  }

  async #pair(hostId: string): Promise<void> {
    const host = this.#store.get(hostId)
    const client = host && (await this.#feed.client(hostId))
    if (!host || !client) {
      return
    }
    const link = await vscode.window.showInputBox({
      title: `Pair ${host.name} with another gateway`,
      prompt: "Paste the other gateway's pairing link (workerdeck pair-link prints it). It holds that gateway's key.",
      password: true,
      ignoreFocusOut: true,
      validateInput: (value) =>
        value.trim() === '' || parsePairingLink(value) ? undefined : 'Not a pairing link: expected https://host/#pair=key',
    })
    if (!link?.trim()) {
      return
    }
    try {
      const pair = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Pairing ${host.name}...` },
        () => client.pairGateway(link.trim()),
      )
      void vscode.window.showInformationMessage(`${host.name} is paired with ${pair.name}.`)
    } catch (error) {
      void vscode.window.showErrorMessage(`Pairing failed: ${messageOf(error)}`)
    }
    await this.#afterMeshChange()
  }

  async #rename(hostId: string): Promise<void> {
    const host = this.#store.get(hostId)
    const client = host && (await this.#feed.client(hostId))
    if (!host || !client) {
      return
    }
    let current: string | undefined = this.#mesh[hostId]?.name
    if (current === undefined) {
      try {
        current = (await client.meta()).name
      } catch {}
    }
    const name = await vscode.window.showInputBox({
      title: `Rename gateway ${host.name}`,
      prompt: 'The name paired gateways show for this one.',
      value: current ?? '',
      validateInput: (value) => (value.trim() ? undefined : 'A name is required'),
    })
    if (!name?.trim() || name.trim() === current) {
      return
    }
    try {
      await client.renameGateway(name.trim())
    } catch (error) {
      void vscode.window.showErrorMessage(`Renaming failed: ${messageOf(error)}`)
    }
    await this.#afterMeshChange()
  }

  async #unpair(hostId: string, gatewayId: string): Promise<void> {
    const host = this.#store.get(hostId)
    const client = host && (await this.#feed.client(hostId))
    if (!host || !client) {
      return
    }
    const pair = this.#mesh[hostId]?.pairs.find((p) => p.gatewayId === gatewayId)
    const label = pair ? `${pair.name} (${pair.gatewayId})` : gatewayId
    const confirmed = await vscode.window.showWarningMessage(
      `Unpair ${label} from ${host.name}? Agents on the two gateways can no longer message or peek at each other. Team links across them stay and show as unavailable until the gateways pair again, which needs a new pairing link.`,
      { modal: true },
      'Unpair',
    )
    if (confirmed !== 'Unpair') {
      return
    }
    try {
      await client.unpairGateway(gatewayId)
    } catch (error) {
      void vscode.window.showErrorMessage(`Unpairing failed: ${messageOf(error)}`)
    }
    await this.#afterMeshChange()
  }

  async #remove(hostId: string): Promise<void> {
    const host = this.#store.get(hostId)
    if (!host) {
      return
    }
    if (host.managed) {
      const answer = await vscode.window.showInformationMessage(
        `"${host.name}" is run by Host Mode. Turn Host Mode off to remove it.`,
        'Host Mode Settings',
      )
      if (answer === 'Host Mode Settings') {
        await vscode.commands.executeCommand('workerdeck.host.openSettings')
      }
      return
    }
    const confirmed = await vscode.window.showWarningMessage(
      `Remove gateway "${host.name}"? Its auth key is deleted from the keychain.`,
      { modal: true },
      'Remove',
    )
    if (confirmed === 'Remove') {
      await this.#store.remove(hostId)
    }
  }

  dispose(): void {}
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
