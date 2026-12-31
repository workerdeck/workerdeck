import { existsSync, rmSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import * as vscode from 'vscode'
import type { WorkerDeckClient } from '@workerdeck/client'
import { errorMessage, type WidgetInfo } from '@workerdeck/protocol'
import type { PanelPageToHost, WidgetToHost, WidgetToWebview } from './bridge-protocol.ts'
import { clientFor } from './gateway.ts'
import type { GatewayHost } from './hosts.ts'
import { buildPanel, panelImports, type PanelBuild } from './panel-build.ts'
import { answerCall } from './panel-calls.ts'
import { errorPage, htmlPage, scriptPage, type PanelPage } from './panel-html.ts'
import type { PanelDelegate } from './panel-view.ts'
import { WebviewTransportHost } from './webview-transports.ts'
import { WidgetServer } from './widget-server.ts'

type WidgetSession = { host: GatewayHost; sessionId: string }
type Built = { key: string; at: string; dir: string; build: PanelBuild; files: string; out: string; open: number; stale: boolean }

const SHARED_POLL_MS = 2000
const HEIGHT_SETTLE_MS = 1000
const MAX_ERRORS = 10
const MAX_BUILDS = 24

export function isWidgetMessage(msg: { kind: string }): msg is WidgetToHost {
  return msg.kind.startsWith('wd-widget-')
}

// Files, builds and the page server, shared by every session view of this window.
export class Widgets implements vscode.Disposable {
  readonly delegate: PanelDelegate
  readonly #server = new WidgetServer(async (url) => (await vscode.env.asExternalUri(vscode.Uri.parse(url))).toString(true))
  readonly #builds = new Map<string, Promise<Built>>()
  readonly #runtime: string
  readonly #saves = new Map<string, Promise<void>>()
  #root: Promise<string> | undefined

  constructor(delegate: PanelDelegate) {
    this.delegate = delegate
    this.#runtime = this.#server.folder(vscode.Uri.joinPath(delegate.extensionUri, 'dist', 'panel').fsPath)
  }

  dispose(): void {
    this.#server.dispose()
    void this.#root?.then((root) => rmSync(root, { recursive: true, force: true })).catch(() => undefined)
  }

  // One build per version of a widget. The system may clear a temp folder under a window that stays open for days.
  async build(client: WorkerDeckClient, { host, sessionId }: WidgetSession, widget: WidgetInfo): Promise<Built> {
    const key = widgetKey({ host, sessionId }, widget.id)
    const versioned = `${key}\n${widget.version}`
    const held = await this.#builds.get(versioned)?.catch(() => undefined)
    if (held && existsSync(join(held.build.out, 'panel.css'))) {
      return held
    }
    const making = this.#make(client, sessionId, widget, versioned)
    this.#builds.set(versioned, making)
    making.catch(() => this.#builds.delete(versioned))
    const built = await making
    await this.#retire(key, versioned)
    return built
  }

  // One queue per widget, not per frame: a widget scrolled away and back must read what it saved before it left.
  save(session: WidgetSession, widgetId: string, run: () => Promise<void>): Promise<void> {
    const key = widgetKey(session, widgetId)
    const saving = (this.#saves.get(key) ?? Promise.resolve()).then(run)
    const settled = saving.catch(() => undefined)
    this.#saves.set(key, settled)
    void settled.then(() => {
      if (this.#saves.get(key) === settled) {
        this.#saves.delete(key)
      }
    })
    return saving
  }

  async saved(session: WidgetSession, widgetId: string): Promise<void> {
    await this.#saves.get(widgetKey(session, widgetId))
  }

  // Older versions of a widget, and the oldest builds over the limit. One a frame still shows goes when that frame closes.
  async #retire(key: string, latest: string): Promise<void> {
    const builds = await Promise.all([...this.#builds.values()].map((made) => made.catch(() => undefined)))
    let extra = this.#builds.size - MAX_BUILDS
    for (const built of builds) {
      if (built && built.key !== latest && (built.key.startsWith(`${key}\n`) || extra-- > 0)) {
        built.stale = true
        this.#discard(built)
      }
    }
  }

  #discard(built: Built): void {
    if (!built.stale || built.open > 0) {
      return
    }
    this.#builds.delete(built.key)
    this.#server.remove(built.files)
    this.#server.remove(built.out)
    void rm(built.at, { recursive: true, force: true }).catch(() => undefined)
  }

  async check(session: WidgetSession, widgetId: string): Promise<void> {
    const client = await clientFor(this.delegate.store, session.host)
    if (!client) {
      return
    }
    const { widget } = await client.readWidget(session.sessionId, widgetId, { files: false })
    const { errors } = (await this.build(client, session, widget)).build
    if (errors.length > 0) {
      await client.updateWidget(session.sessionId, widgetId, { report: { version: widget.version, errors: errors.slice(0, MAX_ERRORS) } })
    }
  }

  async page(built: Built, widget: WidgetInfo, session: WidgetSession, theme: PanelPageTheme): Promise<{ url: string; close: () => void }> {
    const base = await this.#server.base()
    const { dir, build } = built
    const urls = { dir: `${base}/${built.files}`, out: `${base}/${built.out}` }
    const page: PanelPage = {
      ...urls,
      cspSource: new URL(base).origin,
      runtime: `${base}/${this.#runtime}`,
      modules: build.modules,
      imports: panelImports(build, urls),
      version: widget.version,
      state: widget.state,
      widget: { props: widget.props, session: { hostId: session.host.id, sessionId: session.sessionId }, theme },
    }
    const html =
      build.errors.length > 0
        ? errorPage(build.errors, page)
        : /\.html$/i.test(widget.entry)
          ? htmlPage(await readFile(join(dir, widget.entry), 'utf8'), page)
          : scriptPage(widget.entry, page)
    const name = this.#server.page(html)
    built.open++
    const close = () => {
      this.#server.remove(name)
      built.open--
      this.#discard(built)
    }
    return { url: `${base}/${name}`, close }
  }

  async #make(client: WorkerDeckClient, sessionId: string, { id, version }: WidgetInfo, key: string): Promise<Built> {
    const { widget, files = {} } = await client.readWidget(sessionId, id)
    if (widget.version !== version) {
      throw new Error('The widget has just changed.')
    }
    this.#root ??= mkdtemp(join(tmpdir(), 'workerdeck-widgets-'))
    const root = await this.#root
    await mkdir(root, { recursive: true, mode: 0o700 })
    const at = await mkdtemp(join(root, `${id}-`))
    const dir = join(at, 'files')
    await mkdir(dir)
    for (const [name, data] of Object.entries(files)) {
      const path = join(dir, name)
      if (!path.startsWith(dir + sep)) {
        throw new Error(`Invalid file name ${JSON.stringify(name)}`)
      }
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, Buffer.from(data, 'base64'))
    }
    const build = await buildPanel(dir, join(at, 'out'))
    return { key, at, dir, build, files: this.#server.folder(dir), out: this.#server.folder(build.out), open: 0, stale: false }
  }
}

function widgetKey({ host, sessionId }: WidgetSession, widgetId: string): string {
  return [host.id, sessionId, widgetId].join('\n')
}

type PanelPageTheme = Extract<WidgetToHost, { kind: 'wd-widget-open' }>['theme']

// The frames of one session page. Everything here ends with that page.
export class WidgetFrames {
  readonly #widgets: Widgets
  readonly #post: (msg: WidgetToWebview) => void
  readonly #frames = new Map<number, WidgetFrame>()

  constructor(widgets: Widgets, post: (msg: WidgetToWebview) => void) {
    this.#widgets = widgets
    this.#post = post
  }

  handle(msg: WidgetToHost, session: WidgetSession | undefined): void {
    if (msg.kind === 'wd-widget-check') {
      if (session) {
        void this.#widgets.check(session, msg.widgetId).catch(() => undefined)
      }
      return
    }
    const frame = this.#frames.get(msg.frame)
    switch (msg.kind) {
      case 'wd-widget-open': {
        if (session && !frame) {
          this.#frames.set(msg.frame, new WidgetFrame(this.#widgets, session, msg, this.#post))
        }
        return
      }
      case 'wd-widget-close': {
        frame?.dispose()
        this.#frames.delete(msg.frame)
        return
      }
      case 'wd-widget-height': {
        frame?.keepHeight(msg.height)
        return
      }
      case 'wd-widget-in': {
        void frame?.receive(msg.message)
      }
    }
  }

  dispose(): void {
    for (const frame of this.#frames.values()) {
      frame.dispose()
    }
    this.#frames.clear()
  }
}

class WidgetFrame {
  readonly #widgets: Widgets
  readonly #session: WidgetSession
  readonly #frame: number
  readonly #widgetId: string
  readonly #post: (msg: WidgetToWebview) => void
  readonly #transports: WebviewTransportHost
  readonly #watchKey: string
  #client: WorkerDeckClient | undefined
  #widget: WidgetInfo | undefined
  #closePage: (() => void) | undefined
  #deck: vscode.Disposable | undefined
  #poll: ReturnType<typeof setInterval> | undefined
  #heightTimer: ReturnType<typeof setTimeout> | undefined
  #errors: string[] = []
  #saves = 0
  #stateText = ''
  #disposed = false

  constructor(
    widgets: Widgets,
    session: WidgetSession,
    { frame, widgetId, theme }: Extract<WidgetToHost, { kind: 'wd-widget-open' }>,
    post: (msg: WidgetToWebview) => void,
  ) {
    this.#widgets = widgets
    this.#session = session
    this.#frame = frame
    this.#widgetId = widgetId
    this.#post = post
    this.#watchKey = `widget:${session.host.id}:${session.sessionId}:${widgetId}:${Math.random()}`
    this.#transports = new WebviewTransportHost(widgets.delegate.store, (message) => this.#out(message))
    this.#open(theme).catch((error: unknown) => {
      if (!this.#disposed) {
        this.#post({ kind: 'wd-widget-failed', frame, error: errorMessage(error) })
      }
    })
  }

  dispose(): void {
    this.#disposed = true
    this.#closePage?.()
    this.#closePage = undefined
    this.#deck?.dispose()
    clearInterval(this.#poll)
    this.#transports.dispose()
    this.#widgets.delegate.setWatching(this.#watchKey, false)
  }

  // Saved once it holds still: a widget that animates its height reports it many times a second.
  keepHeight(height: number): void {
    clearTimeout(this.#heightTimer)
    this.#heightTimer = setTimeout(() => {
      this.#client?.updateWidget(this.#session.sessionId, this.#widgetId, { height }).catch(() => undefined)
    }, HEIGHT_SETTLE_MS)
  }

  async receive(msg: PanelPageToHost): Promise<void> {
    if (this.#disposed || (await this.#transports.handle(msg))) {
      return
    }
    switch (msg.kind) {
      // Said by `@workerdeck/panel` when it loads: a page without it has no use for the live lists.
      case 'wd-ready': {
        if (!this.#deck) {
          const { delegate } = this.#widgets
          const push = () => this.#out({ kind: 'wd-sidebar-state', state: delegate.state() })
          this.#deck = delegate.onDidChange(push)
          delegate.setWatching(this.#watchKey, true)
          push()
        }
        return
      }
      case 'wd-page-ready': {
        this.#report()
        return
      }
      case 'wd-page-state': {
        this.#save(msg.state)
        return
      }
      case 'wd-page-error': {
        if (this.#errors.length < MAX_ERRORS && !this.#errors.includes(msg.message)) {
          this.#errors.push(msg.message)
          this.#report()
        }
        return
      }
      case 'wd-page-call': {
        // A widget has no tab to put a badge on.
        this.#out(await answerCall({ ...this.#widgets.delegate.calls, setBadge: () => undefined }, msg))
      }
    }
  }

  async #open(theme: PanelPageTheme): Promise<void> {
    const { host, sessionId } = this.#session
    const client = await clientFor(this.#widgets.delegate.store, host)
    if (!client) {
      throw new Error('The gateway is not reachable.')
    }
    this.#client = client
    await this.#widgets.saved(this.#session, this.#widgetId)
    const { widget } = await client.readWidget(sessionId, this.#widgetId, { files: false })
    this.#widget = widget
    this.#stateText = JSON.stringify(widget.state ?? null)
    const built = await this.#widgets.build(client, this.#session, widget)
    const page = await this.#widgets.page(built, widget, this.#session, theme)
    if (this.#disposed) {
      page.close()
      return
    }
    this.#closePage = page.close
    if (built.build.errors.length > 0) {
      this.#errors = built.build.errors.slice(0, MAX_ERRORS)
    }
    if (widget.shared) {
      this.#poll = setInterval(() => void this.#pull(client), SHARED_POLL_MS)
    }
    this.#post({ kind: 'wd-widget-page', frame: this.#frame, url: page.url, height: widget.height })
  }

  #out(message: Extract<WidgetToWebview, { kind: 'wd-widget-out' }>['message']): void {
    if (!this.#disposed) {
      this.#post({ kind: 'wd-widget-out', frame: this.#frame, message })
    }
  }

  #report(): void {
    const version = this.#widget?.version
    if (version !== undefined) {
      const report = { version, errors: [...this.#errors] }
      this.#client?.updateWidget(this.#session.sessionId, this.#widgetId, { report }).catch(() => undefined)
    }
  }

  // Also after the frame is gone: the last change is often made just before scrolling on.
  #save(state: unknown): void {
    this.#saves++
    this.#stateText = JSON.stringify(state ?? null)
    const version = this.#widget?.version
    const client = this.#client
    if (version === undefined || !client) {
      return
    }
    const { sessionId } = this.#session
    this.#widgets
      .save(this.#session, this.#widgetId, () =>
        client.updateWidget(sessionId, this.#widgetId, { state: { version, value: state ?? null } }),
      )
      .catch((error: unknown) => {
        void vscode.window.showWarningMessage(`${this.#widget?.title ?? 'Widget'}: could not save. ${errorMessage(error)}`)
      })
  }

  async #pull(client: WorkerDeckClient): Promise<void> {
    const saves = this.#saves
    await this.#widgets.saved(this.#session, this.#widgetId)
    const found = await client.readWidget(this.#session.sessionId, this.#widgetId, { files: false }).catch(() => undefined)
    const text = found && JSON.stringify(found.widget.state ?? null)
    if (text !== undefined && saves === this.#saves && text !== this.#stateText) {
      this.#stateText = text
      this.#out({ kind: 'wd-page-state', state: found?.widget.state ?? null })
    }
  }
}
