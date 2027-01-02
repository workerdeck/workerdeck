import type { HostSearchMatch, HostSearchRequest } from '@workerdeck/protocol'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostToSearch, SearchToHost } from '../src/bridge-protocol.ts'
import type { GatewayHost, HostStore } from '../src/hosts.ts'

const gateways = vi.hoisted(() => ({
  canSearch: new Map<string, boolean | undefined>(),
  canWrite: true,
  hang: false,
  runs: [] as { host: string; path: string; signal?: AbortSignal }[],
}))

type FakeDocument = { text: string; isDirty: boolean; saves: 'ok' | 'refused' | 'throws'; saved?: string }

const editor = vi.hoisted(() => ({
  documents: new Map<string, FakeDocument>(),
  confirm: async (): Promise<string | undefined> => 'Replace',
  asked: [] as { message: string; detail?: string }[],
  errors: [] as string[],
  warnings: [] as string[],
  preview: undefined as { provideTextDocumentContent: (uri: unknown) => string } | undefined,
}))

vi.mock('vscode', () => {
  class Uri {
    constructor(
      readonly scheme: string,
      readonly authority: string,
      readonly path: string,
    ) {}
    static file(path: string) {
      return new Uri('file', '', path)
    }
    static from(parts: { scheme: string; authority?: string; path: string; query?: string }) {
      return new Uri(parts.scheme, parts.authority ?? '', parts.path + (parts.query ? `?${parts.query}` : ''))
    }
    static parse(text: string) {
      const [, scheme, authority, path] = /^([^:]+):\/\/([^/]*)(.*)$/.exec(text)!
      return new Uri(scheme!, authority!, path!)
    }
    static joinPath(base: Uri, ...parts: string[]) {
      return base.with({ path: [base.path, ...parts].join('/') })
    }
    with(change: { path: string }) {
      return new Uri(this.scheme, this.authority, change.path)
    }
    toString() {
      return `${this.scheme}://${this.authority}${this.path}`
    }
  }
  class EventEmitter<T> {
    #listeners = new Set<(value: T) => void>()
    event = (listener: (value: T) => void) => {
      this.#listeners.add(listener)
      return { dispose: () => this.#listeners.delete(listener) }
    }
    fire(value: T) {
      this.#listeners.forEach((listener) => listener(value))
    }
    dispose() {}
  }
  class Range {
    start: { line: number; character: number }
    end: { line: number; character: number }
    constructor(line: number, character: number, endLine: number, endCharacter: number) {
      this.start = { line, character }
      this.end = { line: endLine, character: endCharacter }
    }
  }
  const offsetAt = (text: string, at: { line: number; character: number }) =>
    text
      .split('\n')
      .slice(0, at.line)
      .reduce((sum, line) => sum + line.length + 1, 0) + at.character
  class WorkspaceEdit {
    edits: { uri: string; range: Range; text: string }[] = []
    replace(uri: Uri, range: Range, text: string) {
      this.edits.push({ uri: uri.toString(), range, text })
    }
  }
  const nothing = () => ({ dispose() {} })
  return {
    Uri,
    EventEmitter,
    RelativePattern: class {},
    Range,
    WorkspaceEdit,
    TabInputText: class {},
    TabInputCustom: class {},
    ViewColumn: { Beside: -2 },
    env: { appRoot: '/app' },
    extensions: { all: [], onDidChange: nothing, getExtension: () => undefined },
    languages: { onDidChangeDiagnostics: nothing, getDiagnostics: () => [] },
    commands: { executeCommand: vi.fn(async () => undefined) },
    window: {
      showWarningMessage: async (message: string, options?: { modal?: boolean; detail?: string }) => {
        if (!options?.modal) {
          editor.warnings.push(message)
          return undefined
        }
        editor.asked.push({ message, detail: options.detail })
        return editor.confirm()
      },
      showErrorMessage: async (message: string) => void editor.errors.push(message),
      onDidChangeActiveTextEditor: nothing,
      tabGroups: { onDidChangeTabs: nothing, activeTabGroup: {} },
    },
    workspace: {
      registerTextDocumentContentProvider: (_: string, provider: NonNullable<typeof editor.preview>) => {
        editor.preview = provider
        return nothing()
      },
      openTextDocument: async (uri: Uri) => {
        const held = editor.documents.get(uri.toString())
        if (!held) {
          throw new Error('not found')
        }
        return {
          get isDirty() {
            return held.isDirty
          },
          getText: (range?: Range) =>
            range ? held.text.slice(offsetAt(held.text, range.start), offsetAt(held.text, range.end)) : held.text,
          lineAt: (line: number) => ({ text: held.text.split('\n')[line]!.replace(/\r$/, '') }),
          offsetAt: (at: { line: number; character: number }) => offsetAt(held.text, at),
          save: async () => {
            if (held.saves === 'throws') {
              throw new Error('refused')
            }
            if (held.saves === 'ok') {
              held.saved = held.text
              held.isDirty = false
            }
            return held.saves === 'ok'
          },
        }
      },
      applyEdit: async (edit: WorkspaceEdit) => {
        for (const { uri, range, text } of [...edit.edits].reverse()) {
          const held = editor.documents.get(uri)!
          held.text = held.text.slice(0, offsetAt(held.text, range.start)) + text + held.text.slice(offsetAt(held.text, range.end))
          held.isDirty = true
        }
        return true
      },
      onDidChangeConfiguration: nothing,
      getConfiguration: () => ({ get: () => undefined }),
      createFileSystemWatcher: () => ({ onDidCreate: nothing, onDidDelete: nothing, onDidChange: nothing, dispose() {} }),
    },
  }
})
vi.mock('../src/machine.ts', () => ({ isLocalHost: async (_: unknown, host: GatewayHost) => host.id === 'laptop' }))
vi.mock('../src/webview-html.ts', () => ({ webviewHtml: () => '' }))
vi.mock('../src/icon-theme.ts', () => ({
  iconThemeRoot: () => undefined,
  loadIconTheme: async () => ({ css: '', roots: [], fileIcons: false }),
  codiconCss: () => ({ css: '' }),
  languageIndex: () => ({ names: new Map(), extensions: new Map() }),
}))
vi.mock('../src/gateway.ts', () => ({
  clientFor: async (_: unknown, host: GatewayHost) => ({
    listHostRoots: async () => ({ roots: [], canWrite: gateways.canWrite, canSearch: gateways.canSearch.get(host.id) }),
    searchHostFiles: async function* (request: HostSearchRequest, { signal }: { signal: AbortSignal }) {
      gateways.runs.push({ host: host.id, path: request.path, signal })
      if (gateways.hang) {
        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
      }
      yield { type: 'done', files: 0, matches: 0, truncated: false }
    },
  }),
}))

const vscode = await import('vscode')
const { FilesViewProvider } = await import('../src/files-view.ts')
const { SearchViewProvider } = await import('../src/search-view.ts')

const laptop = { id: 'laptop', name: 'Laptop', baseUrl: 'http://127.0.0.1:1' } as GatewayHost
const mini = { id: 'mini', name: 'Mini', baseUrl: 'http://mini:1' } as GatewayHost

function setup() {
  const store = {} as HostStore
  const fsp = { onDidChangeFile: () => ({ dispose() {} }) } as never
  const files = new FilesViewProvider(vscode.Uri.file('/ext'), store, fsp)
  const search = new SearchViewProvider(vscode.Uri.file('/ext'), store, files)
  const posted: HostToSearch[] = []
  let receive!: (msg: SearchToHost) => void
  let visibility!: () => void
  const view = {
    visible: true,
    title: 'Search',
    webview: {
      options: {},
      html: '',
      postMessage: async (msg: HostToSearch) => posted.push(msg),
      onDidReceiveMessage: (listener: typeof receive) => (receive = listener),
    },
    onDidDispose: () => {},
    onDidChangeVisibility: (listener: () => void) => (visibility = listener),
  }
  search.resolveWebviewView(view as never)
  receive({ kind: 'wd-ready' })
  return {
    files,
    search,
    posted,
    view,
    send: (msg: SearchToHost) => receive(msg),
    show: (visible: boolean) => {
      view.visible = visible
      visibility()
    },
    roots: () => posted.filter((msg) => msg.kind === 'wd-search-root').map((msg) => msg.root?.uri),
    last: () => posted.filter((msg) => msg.kind === 'wd-search-root').at(-1),
  }
}

beforeEach(() => {
  gateways.canSearch = new Map<string, boolean | undefined>([
    ['laptop', true],
    ['mini', true],
  ])
  gateways.runs = []
  gateways.canWrite = true
  gateways.hang = false
  editor.documents.clear()
  editor.confirm = async () => 'Replace'
  editor.asked = []
  editor.errors = []
  editor.warnings = []
})

describe('the Search view scope', () => {
  it('follows the Files view across projects, worktrees and gateways', async () => {
    const t = setup()
    await vi.waitFor(() => expect(t.roots()).toEqual([undefined]))
    await t.files.setScope({ host: laptop, folder: '/repo' })
    expect(t.view.title).toBe('repo')
    await t.files.setScope({ host: laptop, folder: '/trees/feat' })
    await t.files.setScope({ host: mini, folder: '/team/deck' })
    expect(t.view.title).toBe('Mini: team/deck')
    await t.files.setScope(undefined)
    expect(t.roots()).toEqual([undefined, 'file:///repo', 'file:///trees/feat', 'workerdeck://mini/team/deck', undefined])
  })

  it('searches the gateway that holds the folder and ignores a run for a folder it has left', async () => {
    const t = setup()
    await t.files.setScope({ host: mini, folder: '/repo' })
    await t.files.setScope({ host: laptop, folder: '/repo' })
    const request = { path: '/repo', query: 'x' }
    t.send({ kind: 'wd-search-run', id: 1, root: 'workerdeck://mini/repo', request })
    t.send({ kind: 'wd-search-run', id: 2, root: 'file:///repo', request })
    await vi.waitFor(() => expect(gateways.runs).toMatchObject([{ host: 'laptop', path: '/repo' }]))
  })

  it('opens a result on the machine it was found on', async () => {
    const t = setup()
    await t.files.setScope({ host: laptop, folder: '/repo' })
    t.send({ kind: 'wd-search-open', root: 'workerdeck://mini/repo', path: '/repo/a.ts', mode: 'preview' })
    await vi.waitFor(() => {
      const call = vi.mocked(vscode.commands.executeCommand).mock.calls.find(([command]) => command === 'vscode.open')
      expect(String(call?.[1])).toBe('workerdeck://mini/repo/a.ts')
    })
  })

  it('leaves a hidden view alone until it is shown', async () => {
    const t = setup()
    await vi.waitFor(() => expect(t.roots()).toHaveLength(1))
    t.show(false)
    await t.files.setScope({ host: laptop, folder: '/a' })
    await t.files.setScope({ host: laptop, folder: '/b' })
    expect(t.roots()).toHaveLength(1)
    t.show(true)
    expect(t.roots()).toEqual([undefined, 'file:///b'])
  })

  it('says why a gateway cannot search, and asks again when shown', async () => {
    gateways.canSearch.set('mini', undefined)
    const t = setup()
    await t.files.setScope({ host: mini, folder: '/repo' })
    await vi.waitFor(() => expect(t.last()).toMatchObject({ root: { unavailable: expect.stringContaining('Update it') } }))
    gateways.canSearch.set('mini', true)
    t.show(false)
    t.show(true)
    await vi.waitFor(() => expect((t.last() as { root: { unavailable?: string } }).root.unavailable).toBeUndefined())
  })
})

describe('a search the host ends', () => {
  const request = { path: '/repo', query: 'x' }
  const ends = (posted: HostToSearch[]) => posted.filter((msg) => msg.kind === 'wd-search-events' && msg.end)

  it('tells the webview when the folder changes under a hidden view', async () => {
    gateways.hang = true
    const t = setup()
    await t.files.setScope({ host: laptop, folder: '/repo' })
    t.send({ kind: 'wd-search-run', id: 7, root: 'file:///repo', request })
    await vi.waitFor(() => expect(gateways.runs).toHaveLength(1))
    t.show(false)
    await t.files.setScope({ host: laptop, folder: '/other' })
    expect(ends(t.posted)).toEqual([{ kind: 'wd-search-events', id: 7, events: [], end: true, stopped: true }])
    expect(gateways.runs[0]!.signal!.aborted).toBe(true)
    await t.files.setScope({ host: laptop, folder: '/repo' })
    t.show(true)
    expect(t.roots().slice(-2)).toEqual(['file:///repo', 'file:///repo'])
  })

  it('answers a run for a folder it has left', async () => {
    const t = setup()
    await t.files.setScope({ host: laptop, folder: '/other' })
    t.send({ kind: 'wd-search-run', id: 8, root: 'file:///repo', request })
    await vi.waitFor(() => expect(ends(t.posted)).toMatchObject([{ id: 8, stopped: true }]))
    expect(gateways.runs).toEqual([])
  })
})

describe('replace', () => {
  const remote = 'workerdeck://mini/repo'

  function document(uri: string, text: string, over: Partial<FakeDocument> = {}): FakeDocument {
    const held: FakeDocument = { text, isDirty: false, saves: 'ok', ...over }
    editor.documents.set(uri, held)
    return held
  }

  function at(line: number, column: number, text: string): HostSearchMatch {
    return { line, column, endLine: line, endColumn: column + text.length, text }
  }

  const replaced = (posted: HostToSearch[]) => posted.filter((msg) => msg.kind === 'wd-search-replaced')

  function request(files: { path: string; matches: HostSearchMatch[] }[], over: object = {}): SearchToHost {
    return { kind: 'wd-search-replace', root: remote, options: { query: 'foo', replace: 'bar' }, files, confirm: false, ...over }
  }

  it('reports only files that were saved', async () => {
    const t = setup()
    const good = document(`${remote}/a.ts`, 'foo foo')
    const refused = document(`${remote}/b.ts`, 'foo', { saves: 'refused' })
    document(`${remote}/c.ts`, 'foo', { saves: 'throws' })
    const files = [
      { path: '/repo/a.ts', matches: [at(0, 0, 'foo'), at(0, 4, 'foo')] },
      { path: '/repo/b.ts', matches: [at(0, 0, 'foo')] },
      { path: '/repo/c.ts', matches: [at(0, 0, 'foo')] },
    ]
    t.send(request(files))
    await vi.waitFor(() => expect(editor.errors).toHaveLength(1))
    expect(editor.errors[0]).toContain('2 files were not saved')
    expect(replaced(t.posted)).toEqual([{ kind: 'wd-search-replaced', root: remote, files: [files[0]] }])
    expect(good.saved).toBe('bar bar')
    expect(refused.saved).toBeUndefined()
  })

  it('claims nothing when every save was refused', async () => {
    const t = setup()
    document(`${remote}/b.ts`, 'foo', { saves: 'refused' })
    t.send(request([{ path: '/repo/b.ts', matches: [at(0, 0, 'foo')] }]))
    await vi.waitFor(() => expect(editor.errors).toHaveLength(1))
    expect(replaced(t.posted)).toEqual([])
  })

  it('leaves an editor that was already dirty unsaved', async () => {
    const t = setup()
    const dirty = document(`${remote}/a.ts`, 'foo', { isDirty: true })
    t.send(request([{ path: '/repo/a.ts', matches: [at(0, 0, 'foo')] }]))
    await vi.waitFor(() => expect(replaced(t.posted)).toHaveLength(1))
    expect(dirty).toMatchObject({ text: 'bar', isDirty: true })
    expect(editor.errors).toEqual([])
  })

  it('skips text that changed since the search and says how much', async () => {
    const t = setup()
    const held = document(`${remote}/a.ts`, 'new foo\nfoo')
    t.send(request([{ path: '/repo/a.ts', matches: [at(0, 0, 'foo'), at(1, 0, 'foo')] }]))
    await vi.waitFor(() => expect(editor.warnings).toHaveLength(1))
    expect(editor.warnings[0]).toContain('1 match changed')
    expect(held.saved).toBe('new foo\nbar')
    expect(replaced(t.posted)).toMatchObject([{ files: [{ matches: [{ line: 1 }] }] }])
  })

  it('never writes a group it cannot fill in, and reads past the match for the ones it can', async () => {
    const t = setup()
    const held = document(`${remote}/a.ts`, 'foo12;')
    const matches = [at(0, 0, 'foo12')]
    t.send(request([{ path: '/repo/a.ts', matches }], { options: { query: '(?P<n>foo\\d+)', isRegex: true, replace: 'bar$1' } }))
    await vi.waitFor(() => expect(editor.warnings).toHaveLength(1))
    expect(held.text).toBe('foo12;')
    t.send(request([{ path: '/repo/a.ts', matches }], { options: { query: 'foo(\\d+)(?=;)', isRegex: true, replace: 'bar$1' } }))
    await vi.waitFor(() => expect(held.saved).toBe('bar12;'))
  })

  it('reads past the match only within its line, and through the document for a multiline search', async () => {
    const t = setup()
    const text = 'foo = 1\nsecret = 2\nend;'
    const held = document(`${remote}/a.ts`, text)
    const files = [{ path: '/repo/a.ts', matches: [at(0, 0, 'foo')] }]
    t.send(request(files, { options: { query: 'foo(?=([^;]*))', isRegex: true, replace: '[$1]' } }))
    await vi.waitFor(() => expect(held.saved).toBe('[ = 1] = 1\nsecret = 2\nend;'))
    const whole = document(`${remote}/a.ts`, text)
    t.send(request(files, { options: { query: 'foo(?=([^;]*\\n))', isRegex: true, replace: '[$1]' } }))
    await vi.waitFor(() => expect(whole.saved).toBe(`[ = 1\nsecret = 2\n]${text.slice(3)}`))
  })

  it('replaces on the gateway that was asked about when the folder changes during the dialog', async () => {
    const t = setup()
    await t.files.setScope({ host: mini, folder: '/repo' })
    const asked = document(`${remote}/a.ts`, 'foo')
    const other = document('file:///repo/a.ts', 'foo')
    editor.confirm = async () => {
      await t.files.setScope({ host: laptop, folder: '/repo' })
      return 'Replace'
    }
    t.send(request([{ path: '/repo/a.ts', matches: [at(0, 0, 'foo')] }], { confirm: true, truncated: true }))
    await vi.waitFor(() => expect(asked.saved).toBe('bar'))
    expect(other.text).toBe('foo')
    expect(editor.asked).toEqual([
      { message: "Replace 1 occurrence across 1 file with 'bar'?", detail: expect.stringContaining('cut short') },
    ])
  })

  it('does nothing when the dialog is dismissed', async () => {
    const t = setup()
    const held = document(`${remote}/a.ts`, 'foo')
    editor.confirm = async () => undefined
    t.send(request([{ path: '/repo/a.ts', matches: [at(0, 0, 'foo')] }], { confirm: true }))
    await vi.waitFor(() => expect(editor.asked).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect([held.text, replaced(t.posted)]).toEqual(['foo', []])
  })

  it('keeps the previews of the same path on two gateways apart', async () => {
    const t = setup()
    const previews: unknown[] = []
    for (const host of ['mini', 'studio']) {
      const root = `workerdeck://${host}/repo`
      document(`${root}/a.ts`, `foo on ${host}`)
      const file = { path: '/repo/a.ts', matches: [at(0, 0, 'foo')] }
      vi.mocked(vscode.commands.executeCommand).mockClear()
      t.send({ kind: 'wd-search-preview', root, options: { query: 'foo', replace: 'bar' }, file })
      await vi.waitFor(() => {
        const call = vi.mocked(vscode.commands.executeCommand).mock.calls.find(([command]) => command === 'vscode.diff')
        expect(call).toBeDefined()
        previews.push(call![2])
      })
    }
    expect(previews.map((uri) => editor.preview!.provideTextDocumentContent(uri))).toEqual(['bar on mini', 'bar on studio'])
  })

  it('says when a remote gateway takes no writes, never for this machine', async () => {
    gateways.canWrite = false
    const t = setup()
    await t.files.setScope({ host: mini, folder: '/repo' })
    await vi.waitFor(() => expect(t.last()).toMatchObject({ root: { readOnly: expect.stringContaining('hostFiles.write') } }))
    await t.files.setScope({ host: laptop, folder: '/repo' })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(t.last()).toEqual({
      kind: 'wd-search-root',
      root: { uri: 'file:///repo', path: '/repo', unavailable: undefined, readOnly: undefined },
    })
  })
})

it('escapes a folder name that reads as a glob', async () => {
  const t = setup()
  await t.files.setScope({ host: laptop, folder: '/repo' })
  await t.search.searchIn(vscode.Uri.file('/repo/app/[id]'))
  expect(t.posted.at(-1)).toMatchObject({ kind: 'wd-search-command', seed: { includes: './app/[[]id[]]' } })
})
