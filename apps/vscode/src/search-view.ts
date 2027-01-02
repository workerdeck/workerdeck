import * as vscode from 'vscode'
import {
  escapeGlob,
  HOST_SEARCH_MAX_RESULTS,
  isMultilineSearch,
  replacementFor,
  type HostSearchEvent,
  type HostSearchMatch,
  type HostSearchRange,
  type HostSearchRequest,
  type ReplaceOptions,
} from '@workerdeck/protocol'
import type { FileOpenMode, HostToSearch, SearchCommand, SearchToHost, WireReplaceFile, WireSearchSettings } from './bridge-protocol.ts'
import type { FilesRoot, FolderScopeSource } from './files-view.ts'
import { clientFor } from './gateway.ts'
import type { HostStore } from './hosts.ts'
import { codiconCss, iconThemeRoot, languageIndex, loadIconTheme } from './icon-theme.ts'
import { WebviewViewHost } from './webview-host.ts'

type SearchRoot = FilesRoot & { unavailable?: string; readOnly?: string }

type Seed = { query?: string; includes?: string }

const BATCH_MS = 40
const PREVIEW_SCHEME = 'workerdeck-replace'

export class SearchViewProvider extends WebviewViewHost<SearchToHost, HostToSearch> implements vscode.Disposable {
  static readonly viewId = 'workerdeck.search'

  protected readonly bundle = 'search.js'

  readonly #store: HostStore
  readonly #runs = new Map<number, AbortController>()
  readonly #previews = new Map<string, string>()
  readonly #previewChanged = new vscode.EventEmitter<vscode.Uri>()
  readonly #disposables: vscode.Disposable[] = []
  readonly #scope: FolderScopeSource
  #root: SearchRoot | undefined
  #seed: Seed | undefined
  #seedCommand: 'focus' | 'replace' = 'focus'

  constructor(extensionUri: vscode.Uri, store: HostStore, scope: FolderScopeSource) {
    super(extensionUri)
    this.#store = store
    this.#scope = scope
    this.#disposables.push(
      scope.onDidChangeRoot(() => this.#syncRoot()),
      this.#previewChanged,
      vscode.workspace.registerTextDocumentContentProvider(PREVIEW_SCHEME, {
        onDidChange: this.#previewChanged.event,
        provideTextDocumentContent: (uri) => this.#previews.get(uri.toString()) ?? '',
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('search') || e.affectsConfiguration('files.exclude')) {
          this.#pushSettings()
        }
        if (e.affectsConfiguration('workbench.iconTheme') || e.affectsConfiguration('files.associations')) {
          void this.#pushTheme()
        }
      }),
    )
  }

  dispose(): void {
    for (const controller of this.#runs.values()) {
      controller.abort()
    }
    for (const disposable of this.#disposables) {
      disposable.dispose()
    }
  }

  protected override resourceRoots(): vscode.Uri[] {
    const theme = iconThemeRoot()
    return [vscode.Uri.joinPath(vscode.Uri.file(vscode.env.appRoot), 'out', 'media'), ...(theme ? [theme] : [])]
  }

  protected override wire(view: vscode.WebviewView): void {
    view.onDidChangeVisibility(() => {
      if (!view.visible) {
        this.#setFocus(false, false)
        return
      }
      this.#pushRoot()
      if (this.#root?.unavailable || this.#root?.readOnly) {
        void this.#checkGateway(this.#root)
      }
    })
  }

  protected override onReady(): void {
    void this.#pushTheme()
    this.#pushSettings()
    this.#pushRoot()
    if (this.#seed) {
      this.post({ kind: 'wd-search-command', command: this.#seedCommand, seed: this.#seed })
      this.#seed = undefined
    }
  }

  protected override resetForReload(): void {
    for (const controller of this.#runs.values()) {
      controller.abort()
    }
    this.#runs.clear()
  }

  #syncRoot(): void {
    const next = this.#scope.root
    if (next && this.#root?.uri.toString() === next.uri.toString()) {
      this.#root = { ...this.#root, host: next.host }
      return
    }
    this.#root = next && { ...next }
    for (const [id, controller] of this.#runs) {
      controller.abort()
      this.#postStopped(id)
    }
    this.#runs.clear()
    void vscode.commands.executeCommand('setContext', 'workerdeck.searchHasRoot', this.#root !== undefined)
    this.#pushRoot()
    if (this.#root) {
      void this.#checkGateway(this.#root)
    }
  }

  // The webview repeats a stopped search once it is told the folder again.
  #postStopped(id: number): void {
    this.post({ kind: 'wd-search-events', id, events: [], end: true, stopped: true })
  }

  async focus(seed: Seed = {}, command: 'focus' | 'replace' = 'focus'): Promise<void> {
    const editor = vscode.window.activeTextEditor
    const selected = editor && !editor.selection.isEmpty ? editor.document.getText(editor.selection) : ''
    const query = seed.query ?? (selected && !selected.includes('\n') ? selected : undefined)
    const next = { ...seed, ...(query !== undefined ? { query } : {}) }
    await vscode.commands.executeCommand(`${SearchViewProvider.viewId}.focus`)
    if (this.ready) {
      this.post({ kind: 'wd-search-command', command, seed: next })
    } else {
      this.#seed = next
      this.#seedCommand = command
    }
  }

  async searchIn(folder: vscode.Uri | undefined): Promise<void> {
    const root = this.#root?.uri
    if (!folder || !root || folder.toString() === root.toString()) {
      await this.focus()
      return
    }
    const relative = folder.path.startsWith(`${root.path}/`) ? folder.path.slice(root.path.length + 1) : undefined
    await this.focus(relative ? { includes: `./${escapeGlob(relative)}` } : {})
  }

  commands(): Record<string, (...args: never[]) => unknown> {
    const command = (name: SearchCommand) => () => this.post({ kind: 'wd-search-command', command: name })
    return {
      'workerdeck.search.find': () => this.focus(),
      'workerdeck.search.refresh': command('refresh'),
      'workerdeck.search.clear': command('clear'),
      'workerdeck.search.viewAsTree': command('viewAsTree'),
      'workerdeck.search.viewAsList': command('viewAsList'),
      'workerdeck.search.collapseAll': command('collapseAll'),
      'workerdeck.search.expandAll': command('expandAll'),
      'workerdeck.search.replace': () => this.focus({}, 'replace'),
      'workerdeck.search.replaceAll': command('replaceAll'),
      'workerdeck.search.toggleCase': command('toggleCase'),
      'workerdeck.search.toggleWord': command('toggleWord'),
      'workerdeck.search.toggleRegex': command('toggleRegex'),
      'workerdeck.search.togglePreserveCase': command('togglePreserveCase'),
    }
  }

  protected override async onMessage(msg: SearchToHost): Promise<void> {
    switch (msg.kind) {
      case 'wd-search-run': {
        await this.#run(msg.id, msg.root, msg.request)
        return
      }
      case 'wd-search-cancel': {
        this.#runs.get(msg.id)?.abort()
        this.#runs.delete(msg.id)
        return
      }
      case 'wd-search-open': {
        await this.#open(uriIn(msg.root, msg.path), msg.range, msg.mode)
        return
      }
      case 'wd-search-replace': {
        await this.#replace(msg.root, msg.options, msg.files, msg.confirm, msg.truncated === true)
        return
      }
      case 'wd-search-preview': {
        await this.#preview(uriIn(msg.root, msg.file.path), msg.options, msg.file, msg.range)
        return
      }
      case 'wd-search-focus': {
        this.#setFocus(msg.focused, msg.input === true)
        return
      }
      case 'wd-search-view': {
        void vscode.commands.executeCommand('setContext', 'workerdeck.searchTree', msg.tree)
        void vscode.commands.executeCommand('setContext', 'workerdeck.searchCollapsed', msg.collapsed)
        void vscode.commands.executeCommand('setContext', 'workerdeck.searchHasResults', msg.hasResults)
        void vscode.commands.executeCommand('setContext', 'workerdeck.searchHasQuery', msg.hasQuery)
        return
      }
      case 'wd-search-copy': {
        await vscode.env.clipboard.writeText(msg.text)
        return
      }
      case 'wd-search-open-settings': {
        await vscode.commands.executeCommand('workbench.action.openSettings', 'search.exclude')
        return
      }
      case 'wd-ready': {
        return
      }
    }
  }

  #setFocus(focused: boolean, input: boolean): void {
    void vscode.commands.executeCommand('setContext', 'workerdeck.searchFocus', focused)
    void vscode.commands.executeCommand('setContext', 'workerdeck.searchInputFocus', focused && input)
  }

  // A gateway that does not answer is left to the search itself, whose error names the reason.
  async #checkGateway(asked: SearchRoot): Promise<void> {
    const uri = asked.uri.toString()
    let canSearch: boolean | undefined
    let canWrite = true
    let noFolders = false
    try {
      const client = await clientFor(this.#store, asked.host)
      if (!client) {
        return
      }
      const roots = await client.listHostRoots()
      canSearch = roots.canSearch
      canWrite = roots.canWrite
    } catch (err) {
      if ((err as { status?: number }).status !== 404) {
        return
      }
      noFolders = true
    }
    const root = this.#root
    const unavailable = canSearch
      ? undefined
      : noFolders
        ? 'This gateway shares no folders. Set the folders it may use (workerdeck.host.cwdRoots or --cwd-root) to search them.'
        : canSearch === false
          ? 'Search is not available on this gateway: ripgrep was not found.'
          : 'This gateway has no search yet. Update it to search its folders.'
    const readOnly = asked.local || canWrite ? undefined : 'This gateway does not accept file changes (hostFiles.write is off).'
    if (root?.uri.toString() === uri && (root.unavailable !== unavailable || root.readOnly !== readOnly)) {
      this.#root = { ...root, unavailable, readOnly }
      this.#pushRoot()
    }
  }

  // A hidden view keeps its last root, so agent clicks do not search folders nobody is looking at.
  #pushRoot(): void {
    const view = this.view
    if (!view || !this.ready || !view.visible) {
      return
    }
    const root = this.#root
    // The title and not the description: VS Code hides a description while the view is alone in its container.
    view.title = root ? scopeLabel(root) : 'Search'
    if (!root) {
      this.post({ kind: 'wd-search-root', message: 'Select an agent or a worktree to search its folder.' })
      return
    }
    this.post({
      kind: 'wd-search-root',
      root: { uri: root.uri.toString(), path: root.uri.path, unavailable: root.unavailable, readOnly: root.readOnly },
    })
  }

  #pushSettings(): void {
    if (this.ready) {
      this.post({ kind: 'wd-search-settings', settings: searchSettings() })
    }
  }

  async #pushTheme(): Promise<void> {
    const view = this.view
    if (!view || !this.ready) {
      return
    }
    const theme = await loadIconTheme(view.webview)
    const codicons = codiconCss(view.webview)
    const allowed = view.webview.options.localResourceRoots ?? []
    const missing = theme.roots.filter((root) => !allowed.some((a) => a.toString() === root.toString()))
    if (missing.length > 0) {
      view.webview.options = { ...view.webview.options, localResourceRoots: [...allowed, ...missing] }
    }
    const languages = languageIndex()
    this.post({
      kind: 'wd-search-theme',
      css: `${codicons.css}\n${theme.css}`,
      fileIcons: theme.fileIcons,
      languages: { names: Object.fromEntries(languages.names), extensions: Object.fromEntries(languages.extensions) },
    })
  }

  async #run(id: number, rootUri: string, request: HostSearchRequest): Promise<void> {
    const root = this.#root
    if (!root || root.uri.toString() !== rootUri) {
      this.#postStopped(id)
      return
    }
    const controller = new AbortController()
    this.#runs.set(id, controller)
    const client = await clientFor(this.#store, root.host)
    if (controller.signal.aborted) {
      return
    }
    if (!client) {
      this.#runs.delete(id)
      this.post({ kind: 'wd-search-events', id, events: [], end: true, failure: 'The gateway is not reachable.' })
      return
    }
    let batch: HostSearchEvent[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    const flush = (end?: boolean, failure?: string) => {
      clearTimeout(timer)
      timer = undefined
      if (!controller.signal.aborted) {
        this.post({ kind: 'wd-search-events', id, events: batch, ...(end ? { end } : {}), ...(failure ? { failure } : {}) })
      }
      batch = []
    }
    try {
      for await (const event of client.searchHostFiles({ ...request, path: root.uri.path }, { signal: controller.signal })) {
        batch.push(event)
        timer ??= setTimeout(() => flush(), BATCH_MS)
      }
      flush(true)
    } catch (err) {
      flush(true, err instanceof Error ? err.message : String(err))
    } finally {
      clearTimeout(timer)
      this.#runs.delete(id)
    }
  }

  async #open(uri: vscode.Uri, range: HostSearchRange | undefined, mode: FileOpenMode): Promise<void> {
    const selection = range && toRange(range)
    const options: vscode.TextDocumentShowOptions =
      mode === 'preview'
        ? { preview: true, preserveFocus: true, selection }
        : mode === 'side'
          ? { preview: false, preserveFocus: false, viewColumn: vscode.ViewColumn.Beside, selection }
          : { preview: false, preserveFocus: false, selection }
    await vscode.commands.executeCommand('vscode.open', uri, options)
  }

  async #replace(root: string, options: ReplaceOptions, files: WireReplaceFile[], confirm: boolean, truncated: boolean): Promise<void> {
    const total = files.reduce((sum, file) => sum + file.matches.length, 0)
    if (total === 0) {
      return
    }
    if (confirm) {
      const occurrences = total === 1 ? '1 occurrence' : `${total} occurrences`
      const across = files.length === 1 ? '1 file' : `${files.length} files`
      const message = options.replace
        ? `Replace ${occurrences} across ${across} with '${options.replace}'?`
        : `Replace ${occurrences} across ${across}?`
      const detail = truncated ? 'The search was cut short, so there may be more matches than these.' : undefined
      const picked = await vscode.window.showWarningMessage(message, { modal: true, detail }, 'Replace')
      if (picked !== 'Replace') {
        return
      }
    }
    const edit = new vscode.WorkspaceEdit()
    const applied: { file: WireReplaceFile; document: vscode.TextDocument; save: boolean }[] = []
    let stale = 0
    let unresolved = 0
    for (const file of files) {
      const uri = uriIn(root, file.path)
      let document: vscode.TextDocument
      try {
        document = await vscode.workspace.openTextDocument(uri)
      } catch {
        stale += file.matches.length
        continue
      }
      const around = surroundings(document, options)
      const kept: HostSearchMatch[] = []
      for (const match of file.matches) {
        const range = toRange(match)
        if (document.getText(range) !== match.text) {
          stale++
          continue
        }
        const replacement = replacementFor(match.text, options, around(range.start))
        if (replacement === undefined) {
          unresolved++
          continue
        }
        edit.replace(uri, range, replacement)
        kept.push(match)
      }
      if (kept.length > 0) {
        applied.push({ file: { path: file.path, matches: kept }, document, save: !document.isDirty })
      }
    }
    if (applied.length > 0 && !(await vscode.workspace.applyEdit(edit))) {
      void vscode.window.showErrorMessage('WorkerDeck: the replacement could not be applied.')
      return
    }
    // An editor that was already dirty keeps its edit unsaved, as in VS Code's own replace.
    const saved = await Promise.all(applied.map(async ({ document, save }) => !save || (await saveDocument(document))))
    const replaced = applied.filter((_, i) => saved[i]).map(({ file }) => file)
    if (replaced.length > 0) {
      this.post({ kind: 'wd-search-replaced', root, files: replaced })
    }
    const unsaved = applied.length - replaced.length
    if (unsaved > 0) {
      void vscode.window.showErrorMessage(
        `WorkerDeck: ${unsaved === 1 ? '1 file was' : `${unsaved} files were`} not saved. The replacement is only in the open editor${unsaved === 1 ? '' : 's'}.`,
      )
    }
    if (unresolved > 0) {
      void vscode.window.showWarningMessage(
        `WorkerDeck: ${unresolved === 1 ? '1 match was' : `${unresolved} matches were`} not replaced, because the groups of this expression could not be filled in.`,
      )
    }
    if (stale > 0) {
      void vscode.window.showWarningMessage(
        `WorkerDeck: ${stale === 1 ? '1 match' : `${stale} matches`} changed since the search and ${stale === 1 ? 'was' : 'were'} not replaced.`,
      )
    }
  }

  async #preview(uri: vscode.Uri, options: ReplaceOptions, file: WireReplaceFile, range: HostSearchRange | undefined): Promise<void> {
    const document = await vscode.workspace.openTextDocument(uri)
    const original = document.getText()
    const around = surroundings(document, options)
    const replaced = [...file.matches]
      .filter((match) => document.getText(toRange(match)) === match.text)
      .map((match) => {
        const start = document.offsetAt(toRange(match).start)
        return {
          start,
          end: document.offsetAt(toRange(match).end),
          text: replacementFor(match.text, options, around(toRange(match).start)) ?? match.text,
        }
      })
      .sort((a, b) => b.start - a.start)
    let text = original
    for (const change of replaced) {
      text = text.slice(0, change.start) + change.text + text.slice(change.end)
    }
    const preview = vscode.Uri.from({ scheme: PREVIEW_SCHEME, authority: uri.authority, path: uri.path, query: uri.scheme })
    this.#previews.set(preview.toString(), text)
    this.#previewChanged.fire(preview)
    const name = uri.path.slice(uri.path.lastIndexOf('/') + 1)
    await vscode.commands.executeCommand('vscode.diff', uri, preview, `${name} ↔ ${name} (Replace Preview)`, {
      preview: true,
      preserveFocus: true,
      ...(range ? { selection: toRange(range) } : {}),
    })
  }
}

async function saveDocument(document: vscode.TextDocument): Promise<boolean> {
  try {
    // Auto Save may have written it first, and then `save` has nothing to do and answers false.
    return (await document.save()) || !document.isDirty
  } catch {
    return false
  }
}

function surroundings(document: vscode.TextDocument, options: ReplaceOptions): (at: vscode.Position) => { text: string; index: number } {
  if (!isMultilineSearch(options)) {
    return (at) => ({ text: document.lineAt(at.line).text, index: at.character })
  }
  const text = document.getText()
  return (at) => ({ text, index: document.offsetAt(at) })
}

function uriIn(root: string, path: string): vscode.Uri {
  return vscode.Uri.parse(root).with({ path })
}

function scopeLabel(root: FilesRoot): string {
  const folder = root.uri.path.split('/').filter(Boolean).slice(-2).join('/')
  return root.local ? folder : `${root.host.name}: ${folder}`
}

function toRange(range: HostSearchRange): vscode.Range {
  return new vscode.Range(range.line, range.column, range.endLine, range.endColumn)
}

function enabledGlobs(value: unknown): string[] {
  if (!value || typeof value !== 'object') {
    return []
  }
  return Object.entries(value as Record<string, unknown>)
    .filter(([, enabled]) => enabled === true)
    .map(([glob]) => glob)
}

function searchSettings(): WireSearchSettings {
  const search = vscode.workspace.getConfiguration('search')
  const files = vscode.workspace.getConfiguration('files')
  const maxResults = search.get<number | null>('maxResults')
  return {
    excludes: [...new Set([...enabledGlobs(files.get('exclude')), ...enabledGlobs(search.get('exclude'))])],
    searchOnType: search.get<boolean>('searchOnType') !== false,
    debounceMs: search.get<number>('searchOnTypeDebouncePeriod') ?? 300,
    maxResults: typeof maxResults === 'number' && maxResults > 0 ? Math.min(maxResults, HOST_SEARCH_MAX_RESULTS) : HOST_SEARCH_MAX_RESULTS,
    viewMode: search.get<string>('defaultViewMode') === 'tree' ? 'tree' : 'list',
    collapseResults: search.get<WireSearchSettings['collapseResults']>('collapseResults') ?? 'alwaysExpand',
    lineNumbers: search.get<boolean>('showLineNumbers') === true,
  }
}
