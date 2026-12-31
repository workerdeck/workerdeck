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
import { parsePanelManifest } from './panel-manifest.ts'
import { PanelView, readText, type Panel, type PanelDelegate } from './panel-view.ts'

const PROJECT_DIR = '.workerdeck-panels'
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
  readonly #views = new Map<string, PanelView>()
  readonly #panels = new Map<string, Panel>()
  readonly #touched = new Set<string>()
  readonly #attempted = new Map<string, string>()
  readonly #asked = new Set<string>()
  readonly #disposables: vscode.Disposable[] = []
  #watchers: vscode.Disposable[] = []
  #timer: ReturnType<typeof setTimeout> | undefined
  #scans: Promise<void> = Promise.resolve()

  constructor(context: vscode.ExtensionContext, personalDir: string, delegate: PanelDelegate) {
    this.#context = context
    this.#delegate = delegate
    this.#personalDir = vscode.Uri.file(personalDir)
    this.#disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.#watch()),
      vscode.workspace.onDidGrantWorkspaceTrust(() => this.#watch()),
    )
    this.#scans = this.#start()
  }

  dispose(): void {
    clearTimeout(this.#timer)
    vscode.Disposable.from(...this.#watchers, ...this.#disposables, ...this.#views.values()).dispose()
  }

  async #start(): Promise<void> {
    await vscode.workspace.fs.createDirectory(this.#personalDir)
    await this.#removeOrphans()
    this.#watch()
  }

  // Project panels are code from the workspace, so an untrusted one runs none.
  #roots(): Root[] {
    const folders = vscode.workspace.isTrusted ? (vscode.workspace.workspaceFolders ?? []) : []
    return [
      { dir: this.#personalDir },
      ...folders
        .filter((folder) => folder.uri.scheme === 'file')
        .map((folder) => ({ dir: vscode.Uri.joinPath(folder.uri, PROJECT_DIR), project: folder.uri.fsPath })),
    ]
  }

  #watch(): void {
    vscode.Disposable.from(...this.#watchers).dispose()
    this.#watchers = this.#roots().flatMap(({ dir, project }) => {
      const pattern =
        project === undefined ? new vscode.RelativePattern(dir, '**') : new vscode.RelativePattern(project, `${PROJECT_DIR}/**`)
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
    for (const [id, view] of this.#views) {
      if (!found.has(id)) {
        view.dispose()
        this.#views.delete(id)
        this.#panels.delete(id)
        void vscode.commands.executeCommand('setContext', panelShownKey(id), false)
      }
    }
    for (const [id, panel] of found) {
      const view = this.#views.get(id)
      const prefix = `${panel.dir.toString()}/`
      this.#panels.set(id, panel)
      if (view) {
        view.update(
          panel,
          touched.filter((uri) => uri.startsWith(prefix)).map((uri) => uri.slice(prefix.length)),
        )
      } else {
        this.#views.set(id, new PanelView(panel, this.#delegate))
      }
      void vscode.commands.executeCommand('setContext', panelShownKey(id), true)
      void this.#sync(panel)
    }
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
        const id = panelId(name, project)
        const json = type === vscode.FileType.Directory ? await readText(vscode.Uri.joinPath(dir, 'panel.json')) : undefined
        if (json === undefined) {
          continue
        }
        try {
          found.set(id, { id, dir, project: project !== undefined, manifest: parsePanelManifest(json, name) })
        } catch (error) {
          void vscode.window.showWarningMessage(`${dir.fsPath}/panel.json: ${(error as Error).message}`)
          const last = this.#panels.get(id)
          if (last) {
            found.set(id, last)
          }
        }
      }
    }
    return found
  }

  async #sync(panel: Panel): Promise<void> {
    const manifest = companionManifest(panel.id, panel.dir.fsPath, panel.manifest, `1.0.${Math.floor(Date.now() / 1000)}`)
    const { hash } = manifest.workerdeckPanel
    const before = installed(panel.id)
    if (before?.workerdeckPanel.hash === hash || this.#attempted.get(panel.id) === hash) {
      return
    }
    if (!(await this.#approved(panel))) {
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
    if (!panel.project || approved.includes(source)) {
      return true
    }
    if (this.#asked.has(source)) {
      return false
    }
    this.#asked.add(source)
    const add = 'Add Panel'
    const picked = await vscode.window.showInformationMessage(
      `This project comes with a panel, "${panel.manifest.title}". Add it to VS Code?`,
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
    const vsix = vscode.Uri.joinPath(dir, `${manifest.name}-${manifest.version}.vsix`)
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
