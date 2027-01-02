import type { HostSearchRequest } from '@workerdeck/protocol'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostToSearch, SearchToHost } from '../src/bridge-protocol.ts'
import type { GatewayHost, HostStore } from '../src/hosts.ts'

const gateways = vi.hoisted(() => ({
  canSearch: new Map<string, boolean | undefined>(),
  runs: [] as { host: string; path: string; signal?: AbortSignal }[],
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
    static from(parts: { scheme: string; authority?: string; path: string }) {
      return new Uri(parts.scheme, parts.authority ?? '', parts.path)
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
  const nothing = () => ({ dispose() {} })
  return {
    Uri,
    EventEmitter,
    RelativePattern: class {},
    Range: class {},
    TabInputText: class {},
    TabInputCustom: class {},
    ViewColumn: { Beside: -2 },
    env: { appRoot: '/app' },
    extensions: { all: [], onDidChange: nothing, getExtension: () => undefined },
    languages: { onDidChangeDiagnostics: nothing, getDiagnostics: () => [] },
    commands: { executeCommand: vi.fn(async () => undefined) },
    window: {
      onDidChangeActiveTextEditor: nothing,
      tabGroups: { onDidChangeTabs: nothing, activeTabGroup: {} },
    },
    workspace: {
      registerTextDocumentContentProvider: nothing,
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
    listHostRoots: async () => ({ roots: [], canWrite: false, canSearch: gateways.canSearch.get(host.id) }),
    searchHostFiles: async function* (request: HostSearchRequest, { signal }: { signal: AbortSignal }) {
      gateways.runs.push({ host: host.id, path: request.path, signal })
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
    description: undefined as string | undefined,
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
})

describe('the Search view scope', () => {
  it('follows the Files view across projects, worktrees and gateways', async () => {
    const t = setup()
    await vi.waitFor(() => expect(t.roots()).toEqual([undefined]))
    await t.files.setScope({ host: laptop, folder: '/repo' })
    expect(t.view.description).toBe('repo')
    await t.files.setScope({ host: laptop, folder: '/trees/feat' })
    await t.files.setScope({ host: mini, folder: '/team/deck' })
    expect(t.view.description).toBe('Mini: team/deck')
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
