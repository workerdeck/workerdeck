import * as vscode from 'vscode'
import { errorMessage, type PanelManifest } from '@workerdeck/protocol'
import type { HostToPanelPage, PanelPageToHost, SidebarState } from './bridge-protocol.ts'
import type { HostStore } from './hosts.ts'
import { panelImports, type PanelBuild } from './panel-build.ts'
import { panelActionId, panelMoreId, panelViewId } from './panel-companion.ts'
import { errorPage, htmlPage, scriptPage, type PanelPage } from './panel-html.ts'
import { WebviewTransportHost } from './webview-transports.ts'

export type Panel = { id: string; dir: vscode.Uri; project: boolean; manifest: PanelManifest; entryFound: boolean; problem?: string }

export type PanelDelegate = {
  extensionUri: vscode.Uri
  store: HostStore
  state: () => SidebarState
  onDidChange: (run: () => void) => vscode.Disposable
  setWatching: (key: string, watching: boolean) => void
  // The extension's own verbs, called by name from the page (`webview/panel/panel.ts`).
  calls: Record<string, (...args: never[]) => unknown>
}

export async function readText(uri: vscode.Uri): Promise<string | undefined> {
  try {
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri))
  } catch {
    return undefined
  }
}

export class PanelView implements vscode.WebviewViewProvider, vscode.Disposable {
  readonly #delegate: PanelDelegate
  readonly #failed: (build: PanelBuild, message: string) => void
  readonly #subscriptions: vscode.Disposable[]
  #commands: vscode.Disposable[] = []
  #panel: Panel
  #build: PanelBuild
  #view: vscode.WebviewView | undefined
  #transports: WebviewTransportHost | undefined
  #listeners: vscode.Disposable[] = []
  // Counts pages: an answer to one page's call must not reach the next, whose calls start at 1 again.
  #document = 0
  #loaded: PanelBuild | undefined
  #version = 0
  #saves = 0
  #disposed = false
  #ready = false
  #badge: number | undefined
  #stateText: string | undefined
  #writes: Promise<void> = Promise.resolve()

  constructor(panel: Panel, build: PanelBuild, delegate: PanelDelegate, failed: (build: PanelBuild, message: string) => void) {
    this.#panel = panel
    this.#build = build
    this.#delegate = delegate
    this.#failed = failed
    this.#subscriptions = [
      vscode.window.registerWebviewViewProvider(panelViewId(panel.id), this, { webviewOptions: { retainContextWhenHidden: true } }),
      delegate.onDidChange(() => this.#pushDeck()),
    ]
    this.#registerCommands()
  }

  dispose(): void {
    this.#disposed = true
    if (this.#view) {
      this.#view.webview.html = ''
    }
    this.#release()
    vscode.Disposable.from(...this.#subscriptions, ...this.#commands).dispose()
  }

  #release(): void {
    this.#view = undefined
    this.#ready = false
    this.#document++
    this.#transports?.dispose()
    this.#transports = undefined
    vscode.Disposable.from(...this.#listeners).dispose()
    this.#listeners = []
    this.#delegate.setWatching(panelViewId(this.#panel.id), false)
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    if (this.#disposed) {
      return
    }
    this.#release()
    const watch = () => this.#delegate.setWatching(panelViewId(this.#panel.id), view.visible)
    this.#view = view
    this.#listeners = [
      view.webview.onDidReceiveMessage((msg: PanelPageToHost) => void this.#onMessage(msg)),
      view.onDidChangeVisibility(watch),
      view.onDidDispose(() => {
        if (this.#view === view) {
          this.#release()
        }
      }),
    ]
    watch()
    this.#header()
    void this.#load()
  }

  update(panel: Panel, build: PanelBuild, files: string[]): void {
    if (this.#disposed) {
      return
    }
    const before = this.#panel.manifest
    this.#panel = panel
    this.#build = build
    this.#header()
    if (JSON.stringify(before.actions) !== JSON.stringify(panel.manifest.actions)) {
      this.#registerCommands()
    }
    if (build !== this.#loaded) {
      void this.#load()
    } else if (files.includes('state.json')) {
      void this.#pushState()
    }
  }

  #post(msg: HostToPanelPage): void {
    void this.#view?.webview.postMessage(msg)
  }

  #registerCommands(): void {
    vscode.Disposable.from(...this.#commands).dispose()
    const { id, manifest } = this.#panel
    const actions = new Set(manifest.actions.map((action) => action.id))
    this.#commands = [
      vscode.commands.registerCommand(panelMoreId(id), () => this.#more()),
      ...[...actions].map((action) =>
        vscode.commands.registerCommand(panelActionId(id, action), () => this.#post({ kind: 'wd-page-action', id: action })),
      ),
    ]
  }

  async #more(): Promise<void> {
    const { title, more } = this.#panel.manifest
    const rows = more.map((item) => ({
      id: item.id,
      label: item.icon ? `$(${item.icon}) ${item.title}` : item.title,
      description: item.description,
    }))
    const picked = await vscode.window.showQuickPick(rows, { title })
    if (picked) {
      this.#post({ kind: 'wd-page-action', id: picked.id })
    }
  }

  #pushDeck(): void {
    if (this.#ready) {
      this.#post({ kind: 'wd-sidebar-state', state: this.#delegate.state() })
    }
  }

  async #pushState(): Promise<void> {
    if (!this.#ready) {
      return
    }
    await this.#writes
    const saves = this.#saves
    const text = (await readText(this.#stateUri())) ?? 'null'
    // A save that started meanwhile is newer than what was read.
    if (text === this.#stateText || saves !== this.#saves) {
      return
    }
    try {
      const state: unknown = JSON.parse(text)
      this.#stateText = text
      this.#post({ kind: 'wd-page-state', state })
    } catch {
      // Caught mid-write: the watcher fires again when the file is whole.
    }
  }

  #stateUri(): vscode.Uri {
    return vscode.Uri.joinPath(this.#panel.dir, 'state.json')
  }

  #header(): void {
    if (this.#view) {
      const { title, description } = this.#panel.manifest
      const badge = this.#badge ?? this.#panel.manifest.badge
      this.#view.description = description
      this.#view.badge = badge ? { value: badge, tooltip: `${title}: ${badge}` } : undefined
    }
  }

  async #load(): Promise<void> {
    const view = this.#view
    const { dir, manifest } = this.#panel
    const build = this.#build
    if (!view) {
      return
    }
    const source = await readText(vscode.Uri.joinPath(dir, manifest.entry))
    await this.#writes
    const stateText = (await readText(this.#stateUri())) ?? 'null'
    if (view !== this.#view || build !== this.#build) {
      return
    }
    let state: unknown = null
    try {
      state = JSON.parse(stateText)
      this.#stateText = stateText
    } catch (error) {
      this.#failed(build, `state.json: ${errorMessage(error)}`)
    }
    this.#ready = false
    this.#document++
    this.#loaded = build
    this.#version = Math.max(Date.now(), this.#version + 1)
    // Socket ids restart with each document, so the last page's transport must not answer the next one.
    this.#transports?.dispose()
    this.#transports = new WebviewTransportHost(this.#delegate.store, (msg) => this.#post(msg))
    const runtime = vscode.Uri.joinPath(this.#delegate.extensionUri, 'dist', 'panel')
    const out = vscode.Uri.file(build.out)
    view.webview.options = { enableScripts: true, localResourceRoots: [dir, out, runtime] }
    const urls = { dir: view.webview.asWebviewUri(dir).toString(), out: view.webview.asWebviewUri(out).toString() }
    // The version also makes VS Code take the page: it ignores an assignment of identical HTML.
    const page: PanelPage = {
      ...urls,
      cspSource: view.webview.cspSource,
      runtime: view.webview.asWebviewUri(runtime).toString(),
      modules: build.modules,
      imports: panelImports(build, urls),
      version: this.#version,
      state,
    }
    view.webview.html =
      source === undefined || build.errors.length > 0
        ? errorPage(build.errors.length > 0 ? build.errors : [`Missing ${manifest.entry}`], page)
        : /\.html?$/i.test(manifest.entry)
          ? htmlPage(source, page)
          : scriptPage(manifest.entry, page)
  }

  async #onMessage(msg: PanelPageToHost): Promise<void> {
    if (await this.#transports?.handle(msg)) {
      return
    }
    switch (msg.kind) {
      case 'wd-page-ready': {
        this.#ready = true
        this.#pushDeck()
        void this.#pushState()
        return
      }
      case 'wd-page-state': {
        this.#save(msg.state)
        return
      }
      case 'wd-page-error': {
        if (msg.version === this.#version) {
          this.#failed(this.#loaded ?? this.#build, msg.message)
        }
        return
      }
      case 'wd-page-call': {
        await this.#call(msg.id, msg.name, msg.args)
      }
    }
  }

  #save(state: unknown): void {
    const text = `${JSON.stringify(state ?? null, null, 2)}\n`
    this.#saves++
    this.#stateText = text
    this.#writes = this.#writes
      .then(() => vscode.workspace.fs.writeFile(this.#stateUri(), new TextEncoder().encode(text)))
      .catch((error: unknown) => {
        void vscode.window.showWarningMessage(`${this.#panel.manifest.title}: could not save. ${errorMessage(error)}`)
      })
  }

  async #call(id: number, name: string, args: unknown[]): Promise<void> {
    const document = this.#document
    const answer = (result: { value?: unknown; error?: string }) => {
      if (document === this.#document) {
        this.#post({ kind: 'wd-page-done', id, ...result })
      }
    }
    try {
      if (name === 'setBadge') {
        this.#badge = typeof args[0] === 'number' ? args[0] : undefined
        this.#header()
        answer({})
        return
      }
      const run = Object.hasOwn(this.#delegate.calls, name) ? this.#delegate.calls[name] : undefined
      if (!run) {
        throw new Error(`There is no "${name}".`)
      }
      const value: unknown = await run(...(args as never[]))
      const json = JSON.stringify(value)
      answer({ value: json === undefined ? undefined : JSON.parse(json) })
    } catch (error) {
      answer({ error: errorMessage(error) })
    }
  }
}
