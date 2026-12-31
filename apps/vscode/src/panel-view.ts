import * as vscode from 'vscode'
import { panelActionId, panelMoreId, panelViewId } from './panel-companion.ts'
import { panelHtml } from './panel-html.ts'
import type { PanelManifest } from './panel-manifest.ts'

export type Panel = { id: string; dir: vscode.Uri; project: boolean; manifest: PanelManifest }
export type PanelDelegate = { compose: (text: string) => void }
type PanelMessage = { kind: 'ready' } | { kind: 'state'; state: unknown } | { kind: 'compose'; text: string }

export async function readText(uri: vscode.Uri): Promise<string | undefined> {
  try {
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri))
  } catch {
    return undefined
  }
}

export class PanelView implements vscode.WebviewViewProvider, vscode.Disposable {
  readonly #delegate: PanelDelegate
  readonly #provider: vscode.Disposable
  #commands: vscode.Disposable[] = []
  #panel: Panel
  #view: vscode.WebviewView | undefined
  #ready = false
  #stateText: string | undefined
  #writes: Promise<void> = Promise.resolve()

  constructor(panel: Panel, delegate: PanelDelegate) {
    this.#panel = panel
    this.#delegate = delegate
    this.#provider = vscode.window.registerWebviewViewProvider(panelViewId(panel.id), this, {
      webviewOptions: { retainContextWhenHidden: true },
    })
    this.#registerCommands()
  }

  dispose(): void {
    vscode.Disposable.from(this.#provider, ...this.#commands).dispose()
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.#view = view
    view.webview.onDidReceiveMessage((msg: PanelMessage) => this.#onMessage(msg))
    view.onDidDispose(() => {
      this.#view = undefined
      this.#ready = false
    })
    this.#header()
    void this.#load()
  }

  update(panel: Panel, files: string[]): void {
    const before = this.#panel.manifest
    this.#panel = panel
    this.#header()
    if (JSON.stringify(before.actions) !== JSON.stringify(panel.manifest.actions)) {
      this.#registerCommands()
    }
    if (before.entry !== panel.manifest.entry || files.some((file) => file !== 'state.json' && file !== 'panel.json')) {
      void this.#load()
    } else if (files.includes('state.json')) {
      void this.#pushState()
    }
  }

  #registerCommands(): void {
    vscode.Disposable.from(...this.#commands).dispose()
    const { id, manifest } = this.#panel
    const actions = new Set(manifest.actions.map((action) => action.id))
    this.#commands = [
      vscode.commands.registerCommand(panelMoreId(id), () => this.#more()),
      ...[...actions].map((action) => vscode.commands.registerCommand(panelActionId(id, action), () => this.#action(action))),
    ]
  }

  #action(id: string): void {
    void this.#view?.webview.postMessage({ kind: 'action', id })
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
      this.#action(picked.id)
    }
  }

  async #pushState(force = false): Promise<void> {
    if (!this.#ready) {
      return
    }
    await this.#writes
    const text = (await readText(this.#stateUri())) ?? 'null'
    if (!force && text === this.#stateText) {
      return
    }
    try {
      const state: unknown = JSON.parse(text)
      this.#stateText = text
      void this.#view?.webview.postMessage({ kind: 'state', state })
    } catch {
      // Caught mid-write: the watcher fires again when the file is whole.
    }
  }

  #stateUri(): vscode.Uri {
    return vscode.Uri.joinPath(this.#panel.dir, 'state.json')
  }

  #header(): void {
    if (this.#view) {
      const { title, description, badge } = this.#panel.manifest
      this.#view.description = description
      this.#view.badge = badge ? { value: badge, tooltip: `${title}: ${badge}` } : undefined
    }
  }

  async #load(): Promise<void> {
    const view = this.#view
    const { dir, manifest } = this.#panel
    if (!view) {
      return
    }
    const source = await readText(vscode.Uri.joinPath(dir, manifest.entry))
    if (view !== this.#view) {
      return
    }
    this.#ready = false
    view.webview.options = { enableScripts: true, localResourceRoots: [dir] }
    const html = panelHtml(source ?? `<p>Missing ${manifest.entry}</p>`, {
      cspSource: view.webview.cspSource,
      base: view.webview.asWebviewUri(dir).toString(),
    })
    // VS Code ignores an assignment of identical HTML, which a change to a linked script would be.
    view.webview.html = `${html}\n<!-- ${Date.now()} -->`
  }

  #onMessage(msg: PanelMessage): void {
    if (msg.kind === 'ready') {
      this.#ready = true
      void this.#pushState(true)
    } else if (msg.kind === 'state') {
      const text = `${JSON.stringify(msg.state ?? null, null, 2)}\n`
      this.#stateText = text
      this.#writes = this.#writes
        .then(() => vscode.workspace.fs.writeFile(this.#stateUri(), new TextEncoder().encode(text)))
        .catch((error: unknown) => {
          void vscode.window.showWarningMessage(`${this.#panel.manifest.title}: could not save. ${String(error)}`)
        })
    } else if (msg.kind === 'compose' && typeof msg.text === 'string') {
      this.#delegate.compose(msg.text)
    }
  }
}
