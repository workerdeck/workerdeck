import * as vscode from 'vscode'
import { webviewHtml } from './webview-html.ts'

// What a `WebviewView` and a `WebviewPanel` have in common, which is all the skeleton needs.
export type WebviewSurface = {
  readonly webview: vscode.Webview
  readonly visible: boolean
  readonly onDidDispose: vscode.Event<void>
}

// The webview skeleton shared by every host: the `#view`/`#ready`/`#htmlVersion` triple,
// `attach`'s options + HTML + message wiring, the `wd-ready` flip, and the dev reloader's
// `reloadWebview()`. Getting the ready/push ordering right is this class's whole job:
// `ready` is false from attach until the webview says `wd-ready`, and it is the subclass's
// `onReady()` that re-pushes whatever the fresh document missed.
//
// `In` is the webview→host message union (it must include `{ kind: 'wd-ready' }`),
// `Out` the host→webview one, `V` the concrete VS Code surface.
export abstract class WebviewHost<In extends { kind: string }, Out, V extends WebviewSurface = vscode.WebviewView> {
  readonly #extensionUri: vscode.Uri
  #view: V | undefined
  #ready = false
  // Bumped by the dev reloader: identical HTML would not re-fetch the bundle.
  #htmlVersion = 0

  constructor(extensionUri: vscode.Uri) {
    this.#extensionUri = extensionUri
  }

  // The webview bundle name under dist/webview, e.g. 'sidebar.js'.
  protected abstract readonly bundle: string

  // Attributes stamped on `#root`. Called per (re)load so live config reads stay live.
  protected rootAttrs(): Record<string, string> {
    return {}
  }

  // Extra webviewHtml options (the panel loads the editor font).
  protected htmlOptions(): { font?: boolean; frames?: boolean } {
    return {}
  }

  // Directories beyond the bundle the webview may load from (an icon theme's fonts and SVGs).
  protected resourceRoots(): vscode.Uri[] {
    return []
  }

  // Wire per-view listeners (transports, visibility) on the fresh view. Runs inside
  // `attach` before the HTML is set.
  protected wire(_view: V): void {}

  // Runs after the view is fully wired - the place for an eager first push.
  protected afterResolve(): void {}

  // First shot at every message (the transport bridge). Return true when consumed.
  protected intercept(_msg: In): Promise<boolean> | boolean {
    return false
  }

  // The `wd-ready` arm: `ready` is already true - re-push what the fresh document missed.
  protected abstract onReady(): void

  // Every message neither the interceptor nor `wd-ready` consumed.
  protected abstract onMessage(msg: In): Promise<void> | void

  // Cleanup when VS Code disposes the view (the view/ready reset has already happened).
  protected onViewDisposed(): void {}

  // Drop anything keyed to the *document* rather than the view, because `reloadWebview` replaces the document while
  // VS Code keeps the surface alive - so neither `attach` nor `onDidDispose` runs. Transports are
  // the case that bites: their sockets are keyed by an id the document allocates from 1, so a surviving socket
  // answers to an id the fresh document has since handed to something else. Per-view listeners belong in `wire`,
  // which must NOT be re-run here - it would double-register them.
  protected resetForReload(): void {}

  protected get view(): V | undefined {
    return this.#view
  }

  protected get ready(): boolean {
    return this.#ready
  }

  protected post(msg: Out): void {
    void this.#view?.webview.postMessage(msg)
  }

  #dist(): vscode.Uri {
    return vscode.Uri.joinPath(this.#extensionUri, 'dist', 'webview')
  }

  protected attach(view: V): void {
    this.#view = view
    this.#ready = false
    this.wire(view)
    const dist = this.#dist()
    view.webview.options = { enableScripts: true, localResourceRoots: [dist, ...this.resourceRoots()] }
    view.webview.html = webviewHtml(view.webview, dist, this.bundle, this.rootAttrs(), 0, this.htmlOptions())
    view.webview.onDidReceiveMessage((msg: In) => void this.#dispatch(msg))
    view.onDidDispose(() => {
      this.#view = undefined
      this.#ready = false
      this.onViewDisposed()
    })
    this.afterResolve()
  }

  async #dispatch(msg: In): Promise<void> {
    if (await this.intercept(msg)) {
      return
    }
    if (msg.kind === 'wd-ready') {
      this.#ready = true
      this.onReady()
      return
    }
    await this.onMessage(msg)
  }

  // Development-mode only (see dev-reload.ts): re-renders the webview in place after a
  // bundle rebuild. The version bump busts the script URL; `ready` drops until the fresh
  // document says `wd-ready` again.
  reloadWebview(): void {
    const view = this.#view
    if (!view) {
      return
    }
    this.#ready = false
    this.resetForReload()
    view.webview.html = webviewHtml(view.webview, this.#dist(), this.bundle, this.rootAttrs(), ++this.#htmlVersion, this.htmlOptions())
  }
}

// The `WebviewView` flavour: VS Code hands the view over through `resolveWebviewView`.
export abstract class WebviewViewHost<In extends { kind: string }, Out>
  extends WebviewHost<In, Out, vscode.WebviewView>
  implements vscode.WebviewViewProvider
{
  resolveWebviewView(view: vscode.WebviewView): void {
    this.attach(view)
  }
}
