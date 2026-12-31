import { randomUUID } from 'node:crypto'
import { readdir, rm, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import * as vscode from 'vscode'
import {
  COMPANION_PUBLISHER,
  companionId,
  companionManifest,
  companionVsix,
  panelId,
  panelShownKey,
  panelViewId,
  type CompanionManifest,
} from './panel-companion.ts'
import { PROJECT_PANELS_DIR, errorMessage, parsePanelManifest } from '@workerdeck/protocol'
import { buildPanel, writePanelReport, type PanelBuild } from './panel-build.ts'
import { PanelView, readText, type Panel, type PanelDelegate } from './panel-view.ts'

const REPORTS_DIR = 'panel-reports'
// Together under the 64 KiB the gateway reads of a report, in any script.
const MAX_ERRORS = 10
const MAX_ERROR_CHARS = 1500
const DAY_MS = 24 * 60 * 60_000
const BUILD_KEPT_MS = 7 * DAY_MS
const APPROVED_KEY = 'workerdeck.panels.approved'
const SETTLE_MS = 80
const APPEAR_MS = 5000

type Root = { dir: vscode.Uri; project?: string }

function installed(id: string): CompanionManifest | undefined {
  return vscode.extensions.getExtension(companionId(id))?.packageJSON as CompanionManifest | undefined
}

export class CustomPanels implements vscode.Disposable {
  readonly #context: vscode.ExtensionContext
  readonly #delegate: PanelDelegate
  readonly #personalDir: vscode.Uri
  readonly #reportsDir: string
  readonly #errors = new Map<string, string[]>()
  readonly #builds = new Map<string, PanelBuild>()
  readonly #views = new Map<string, PanelView>()
  readonly #panels = new Map<string, Panel>()
  readonly #touched = new Set<string>()
  readonly #attempted = new Map<string, string>()
  readonly #asked = new Set<string>()
  readonly #disposables: vscode.Disposable[] = []
  #watchers: vscode.Disposable[] = []
  #disposed = false
  readonly #touching = setInterval(() => void this.#touchBuilds(), DAY_MS)
  #timer: ReturnType<typeof setTimeout> | undefined
  #scans: Promise<void> = Promise.resolve()
  #reports: Promise<void> = Promise.resolve()

  constructor(context: vscode.ExtensionContext, stateDir: string, delegate: PanelDelegate) {
    this.#context = context
    this.#delegate = delegate
    this.#personalDir = vscode.Uri.file(join(stateDir, 'panels'))
    this.#reportsDir = join(stateDir, REPORTS_DIR)
    this.#disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.#watch()),
      vscode.workspace.onDidGrantWorkspaceTrust(() => this.#watch()),
    )
    this.#scans = this.#start()
  }

  dispose(): void {
    this.#disposed = true
    clearInterval(this.#touching)
    clearTimeout(this.#timer)
    vscode.Disposable.from(...this.#watchers, ...this.#disposables, ...this.#views.values()).dispose()
  }

  async #start(): Promise<void> {
    await vscode.workspace.fs.createDirectory(this.#personalDir)
    await this.#removeOrphans()
    await this.#removeOldBuilds()
    this.#watch()
  }

  // Project panels are code from the workspace, so an untrusted one runs none.
  #roots(): Root[] {
    const folders = vscode.workspace.isTrusted ? (vscode.workspace.workspaceFolders ?? []) : []
    return [
      { dir: this.#personalDir },
      ...folders
        .filter((folder) => folder.uri.scheme === 'file')
        .map((folder) => ({ dir: vscode.Uri.joinPath(folder.uri, PROJECT_PANELS_DIR), project: folder.uri.fsPath })),
    ]
  }

  #watch(): void {
    if (this.#disposed) {
      return
    }
    vscode.Disposable.from(...this.#watchers).dispose()
    this.#watchers = this.#roots().flatMap(({ dir, project }) => {
      const pattern =
        project === undefined ? new vscode.RelativePattern(dir, '**') : new vscode.RelativePattern(project, `${PROJECT_PANELS_DIR}/**`)
      const watcher = vscode.workspace.createFileSystemWatcher(pattern)
      const touch = (uri: vscode.Uri) => {
        this.#touched.add(uri.toString())
        this.#schedule()
      }
      return [watcher, watcher.onDidCreate(touch), watcher.onDidChange(touch), watcher.onDidDelete(touch)]
    })
    this.#schedule()
  }

  #schedule(): void {
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => {
      this.#scans = this.#scans.then(() => this.#scan())
    }, SETTLE_MS)
  }

  async #scan(): Promise<void> {
    const touched = [...this.#touched]
    this.#touched.clear()
    const found = await this.#find()
    for (const id of this.#panels.keys()) {
      if (!found.has(id)) {
        this.#views.get(id)?.dispose()
        this.#views.delete(id)
        this.#builds.delete(id)
        this.#panels.delete(id)
        void vscode.commands.executeCommand('setContext', panelShownKey(id), false)
      }
    }
    for (const [id, panel] of found) {
      const prefix = `${panel.dir.toString()}/`
      const files = touched.filter((uri) => uri.startsWith(prefix)).map((uri) => uri.slice(prefix.length))
      const before = this.#panels.get(id)
      const build = this.#builds.get(id)
      this.#panels.set(id, panel)
      if (
        !build ||
        before?.manifest.entry !== panel.manifest.entry ||
        before.entryFound !== panel.entryFound ||
        files.some((file) => file !== 'state.json' && file !== 'panel.json')
      ) {
        this.#builds.set(id, await this.#build(panel))
      } else if (files.includes('panel.json')) {
        // The page stays, so it keeps its build; the report still has to be newer than the edit.
        build.started = Date.now()
        this.#reportBuild(panel, build)
      }
      if (this.#disposed) {
        return
      }
      this.#views.get(id)?.update(panel, this.#builds.get(id)!, files)
      void this.#sync(panel)
    }
  }

  async #build(panel: Panel): Promise<PanelBuild> {
    const started = Date.now()
    // A folder per build: other windows build the same panel, and a page must keep the files it was made of.
    const out = join(this.#buildsDir(), `${panel.id}-${randomUUID()}`)
    const build = await buildPanel(panel.dir.fsPath, out).catch((error: unknown): PanelBuild => ({
      out,
      started,
      modules: {},
      errors: [errorMessage(error)],
    }))
    if (!panel.entryFound) {
      build.errors.push(`panel.json names the entry "${panel.manifest.entry}", which does not exist.`)
    } else if (!/\.html?$/i.test(panel.manifest.entry) && !build.modules[panel.manifest.entry] && build.errors.length === 0) {
      build.errors.push(`"${panel.manifest.entry}" cannot be an entry: use a script or an HTML page whose name does not start with a dot.`)
    }
    this.#reportBuild(panel, build)
    return build
  }

  #reportBuild({ dir, problem }: Panel, { errors, started }: PanelBuild): void {
    this.#report(dir.fsPath, problem ? [problem, ...errors] : errors, started)
  }

  // Marks the builds in use, so that no other window takes them for old.
  async #touchBuilds(): Promise<void> {
    const now = new Date()
    await Promise.all([...this.#builds.values()].map(({ out }) => utimes(out, now, now).catch(() => undefined)))
  }

  #buildsDir(): string {
    return join(this.#context.globalStorageUri.fsPath, 'panels', 'build')
  }

  async #removeOldBuilds(): Promise<void> {
    const dir = this.#buildsDir()
    for (const name of await readdir(dir).catch(() => [])) {
      const made = await stat(join(dir, name)).catch(() => undefined)
      if (made && Date.now() - made.mtimeMs > BUILD_KEPT_MS) {
        await rm(join(dir, name), { recursive: true, force: true }).catch(() => undefined)
      }
    }
  }

  // `at` is when the files were read, so whoever wrote them can tell a report on this version from one on the last.
  #report(dir: string, errors: readonly string[], at: number): void {
    const kept = errors.slice(0, MAX_ERRORS).map((error) => error.slice(0, MAX_ERROR_CHARS))
    this.#errors.set(dir, kept)
    this.#reports = this.#reports.then(() => writePanelReport(this.#reportsDir, { dir, at, errors: kept })).catch(() => undefined)
  }

  // Only of the build now in place: a page about to be replaced must not blame its successor.
  #failed(panel: Panel, build: PanelBuild, message: string): void {
    const dir = panel.dir.fsPath
    if (this.#builds.get(panel.id) !== build) {
      return
    }
    const errors = this.#errors.get(dir) ?? []
    if (!errors.includes(message.slice(0, MAX_ERROR_CHARS)) && errors.length < MAX_ERRORS) {
      this.#report(dir, [...errors, message], build.started)
    }
  }

  // Only once the person agreed: a panel runs its own code with full control of the gateways.
  #show(panel: Panel): void {
    if (this.#disposed || this.#views.has(panel.id) || !this.#panels.has(panel.id)) {
      return
    }
    const failed = (build: PanelBuild, message: string) => this.#failed(panel, build, message)
    this.#views.set(panel.id, new PanelView(this.#panels.get(panel.id)!, this.#builds.get(panel.id)!, this.#delegate, failed))
    void vscode.commands.executeCommand('setContext', panelShownKey(panel.id), true)
  }

  async #find(): Promise<Map<string, Panel>> {
    const found = new Map<string, Panel>()
    for (const { dir: root, project } of this.#roots()) {
      const entries = await vscode.workspace.fs.readDirectory(root).then(
        (rows) => rows,
        () => [],
      )
      for (const [name, type] of entries) {
        const dir = vscode.Uri.joinPath(root, name)
        const id = panelId(dir.fsPath)
        const json = type === vscode.FileType.Directory ? await readText(vscode.Uri.joinPath(dir, 'panel.json')) : undefined
        if (json === undefined) {
          continue
        }
        try {
          const manifest = parsePanelManifest(json, name)
          const entryFound = (await readText(vscode.Uri.joinPath(dir, manifest.entry))) !== undefined
          found.set(id, { id, dir, project: project !== undefined, manifest, entryFound })
        } catch (error) {
          const problem = `panel.json: ${errorMessage(error)}`
          const last = this.#panels.get(id)
          if (last) {
            found.set(id, { ...last, problem })
          } else {
            this.#report(dir.fsPath, [problem], Date.now())
          }
        }
      }
    }
    return found
  }

  async #sync(panel: Panel): Promise<void> {
    const manifest = companionManifest(panel.id, panel.dir.fsPath, panel.manifest, `1.0.${Math.floor(Date.now() / 1000)}`)
    const { hash } = manifest.workerdeckPanel
    if (!(await this.#approved(panel))) {
      return
    }
    this.#show(panel)
    const before = installed(panel.id)
    if (before?.workerdeckPanel.hash === hash || this.#attempted.get(panel.id) === hash) {
      return
    }
    this.#attempted.set(panel.id, hash)
    try {
      await this.#install(manifest)
    } catch (error) {
      void vscode.window.showErrorMessage(`Could not add the panel "${panel.manifest.title}". ${String(error)}`)
      return
    }
    if (!before) {
      await this.#reveal(panel.id)
    } else if (JSON.stringify(before.contributes.viewsContainers) !== JSON.stringify(manifest.contributes.viewsContainers)) {
      const reload = 'Reload Window'
      const picked = await vscode.window.showInformationMessage(
        `The panel "${panel.manifest.title}" has a new name, icon or place. Reload the window to see it.`,
        reload,
      )
      if (picked === reload) {
        void vscode.commands.executeCommand('workbench.action.reloadWindow')
      }
    }
  }

  async #approved(panel: Panel): Promise<boolean> {
    const source = panel.dir.toString()
    const approved = this.#context.globalState.get<string[]>(APPROVED_KEY, [])
    if (approved.includes(source)) {
      return true
    }
    if (this.#asked.has(source)) {
      return false
    }
    this.#asked.add(source)
    const add = 'Add Panel'
    const picked = await vscode.window.showInformationMessage(
      `${panel.project ? 'This project comes with a panel' : 'There is a new panel'}, "${panel.manifest.title}". Its code gets full control of your gateways and agents. Add it?`,
      add,
      'Not Now',
    )
    if (picked !== add) {
      return false
    }
    await this.#context.globalState.update(APPROVED_KEY, [...this.#context.globalState.get<string[]>(APPROVED_KEY, []), source])
    return true
  }

  async #install(manifest: CompanionManifest): Promise<void> {
    // globalStorageUri is a vscode-userdata URI, which the installer answers with "No Servers".
    const dir = vscode.Uri.joinPath(vscode.Uri.file(this.#context.globalStorageUri.fsPath), 'panels')
    const vsix = vscode.Uri.joinPath(dir, `${manifest.name}-${randomUUID()}.vsix`)
    await vscode.workspace.fs.createDirectory(dir)
    await vscode.workspace.fs.writeFile(vsix, companionVsix(manifest))
    try {
      await vscode.commands.executeCommand('workbench.extensions.installExtension', vsix)
    } finally {
      await vscode.workspace.fs.delete(vsix)
    }
  }

  async #reveal(id: string): Promise<void> {
    const deadline = Date.now() + APPEAR_MS
    while (!installed(id) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    await vscode.commands.executeCommand(`${panelViewId(id)}.focus`).then(undefined, () => undefined)
  }

  // Only at startup: a branch switch hides a panel for a moment, and removing it then would lose where the user docked it.
  async #removeOrphans(): Promise<void> {
    for (const extension of vscode.extensions.all) {
      if (!extension.id.startsWith(`${COMPANION_PUBLISHER}.`)) {
        continue
      }
      const { source } = (extension.packageJSON as CompanionManifest).workerdeckPanel
      if ((await readText(vscode.Uri.joinPath(vscode.Uri.file(source), 'panel.json'))) === undefined) {
        await vscode.commands.executeCommand('workbench.extensions.uninstallExtension', extension.id).then(undefined, () => undefined)
      }
    }
  }
}
