import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildPanel, panelImports, urlPath, writePanelReport } from '../src/panel-build.ts'
import { errorPage, htmlPage, scriptPage, type PanelPage } from '../src/panel-html.ts'

let root: string
const page: PanelPage = {
  cspSource: 'https://csp',
  dir: 'https://w/dir',
  out: 'https://w/out',
  runtime: 'https://w/run',
  modules: {},
  imports: {},
  version: 7,
  state: null,
}

async function build(files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, 'panel', name)), { recursive: true })
    await writeFile(join(root, 'panel', name), text)
  }
  return buildPanel(join(root, 'panel'), join(root, 'out'))
}

function built(name: string) {
  return readFile(join(root, 'out', name), 'utf8')
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'wd-panel-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

describe('buildPanel', () => {
  it('compiles TypeScript and JSX and turns other files into importable modules', async () => {
    const { errors, modules } = await build({
      'panel.json': '{}',
      'state.json': '{}',
      'index.tsx': 'type A = 1\nexport const App = (p: { a: A }) => <b className="flex w-[33px] text-fg-3">{p.a}</b>',
      'lib/data.json': '{"a":1}',
      'board.css': 'b{}',
      'logo.png': 'x',
      '.hidden/a.ts': 'broken(',
    })
    expect(errors).toEqual([])
    expect(Object.keys(modules).sort()).toEqual(['board.css', 'index.tsx', 'lib/data.json', 'logo.png'])
    expect(await built('index.tsx.js')).toContain('react/jsx-runtime')
    expect(await built('index.tsx.js')).not.toContain('type A')
    expect(await built('lib/data.json.js')).toBe('export default {"a":1}')
    expect(await built('board.css.js')).toContain('stylesheet')
    const css = await built('panel.css')
    expect(css).toContain('.flex')
    expect(css).toContain('width: 33px')
    expect(css).toContain('var(--fg-3)')
  })

  it('reports a syntax error with its file and still builds the rest', async () => {
    const { errors, modules } = await build({ 'bad.tsx': 'export const a = <b>', 'good.ts': 'export const a = 1' })
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatch(/^bad\.tsx: .*\(1:\d+\)/)
    expect(modules).toEqual({ 'good.ts': 'good.ts.js' })
  })
})

describe('panelImports', () => {
  it('finds a file by its name, without its ending and as .js, from the build and from a page', () => {
    const imports = panelImports({ out: '', started: 0, errors: [], modules: { 'lib/Board.tsx': 'lib/Board.tsx.js' } }, page)
    for (const base of [page.out, page.dir]) {
      for (const name of ['lib/Board.tsx', 'lib/Board', 'lib/Board.js']) {
        expect(imports[`${base}/${name}`]).toBe('https://w/out/lib/Board.tsx.js')
      }
    }
  })
})

describe('odd file names', () => {
  it('writes them as a browser would', () => {
    const page = { out: 'https://w/out', dir: 'https://w/dir' }
    const imports = panelImports({ out: '', started: 0, errors: [], modules: { 'a#b @1.TSX': 'a#b @1.TSX.js' } }, page)
    expect(imports['https://w/out/a%23b%20@1.TSX']).toBe('https://w/out/a%23b%20@1.TSX.js')
    expect(imports['https://w/out/a%23b%20@1']).toBeDefined()
    expect(urlPath('note:https:my file.ts')).toBe('note:https:my%20file.ts')
  })
})

describe('writePanelReport', () => {
  it('names the report by the real path of the panel folder', async () => {
    await build({ 'a.ts': '' })
    await writePanelReport(join(root, 'reports'), { dir: join(root, 'panel'), at: 5, errors: ['boom'] })
    const { createHash } = await import('node:crypto')
    const { realpath } = await import('node:fs/promises')
    const name = createHash('sha256')
      .update(await realpath(join(root, 'panel')))
      .digest('hex')
      .slice(0, 16)
    expect(JSON.parse(await readFile(join(root, 'reports', `${name}.json`), 'utf8'))).toMatchObject({ at: 5, errors: ['boom'] })
  })
})

describe('pages', () => {
  it('points a script tag in an HTML page at the build', () => {
    const html = htmlPage('<!doctype html><script type="module" src="./main.tsx"></script>', {
      ...page,
      modules: { 'main.tsx': 'main.tsx.js' },
    })
    expect(html).toContain('src="https://w/out/main.tsx.js?v=7"')
    expect(html.match(/<!doctype/gi)).toHaveLength(1)
  })

  it('gives a script entry a root and the shared modules', () => {
    const html = scriptPage('index.tsx', {
      ...page,
      modules: { 'index.tsx': 'index.tsx.js' },
      imports: { 'https://w/out/a': 'https://w/out/a.js' },
    })
    expect(html).toContain('<div id="root"></div>')
    expect(html).toContain('"react":"https://w/run/react.js"')
    expect(html).toContain('"https://w/out/a":"https://w/out/a.js?v=7"')
  })

  it('carries the saved state without letting it end the script', () => {
    expect(htmlPage('', { ...page, state: { a: '</script>' } })).toContain(String.raw`JSON.parse("{\"a\":\"\u003c/script>\"}")`)
  })

  it('drops a state sent before its own last change', () => {
    const listeners: ((event: { data: unknown }) => void)[] = []
    const posted: unknown[] = []
    const window = {
      addEventListener: (kind: string, run: (event: { data: unknown }) => void) => kind === 'message' && listeners.push(run),
    } as { addEventListener: unknown; workerdeck?: { state: unknown; setState(next: unknown): void } }
    const script = /<script>([\s\S]*?)<\/script>/.exec(htmlPage('', page))![1]!
    runInNewContext(script, { window, acquireVsCodeApi: () => ({ postMessage: (message: unknown) => posted.push(message) }) })
    const push = (data: object) => listeners.forEach((run) => run({ data: { kind: 'wd-page-state', ...data } }))
    push({ state: 'elsewhere', edit: 0 })
    expect(window.workerdeck!.state).toBe('elsewhere')
    window.workerdeck!.setState('mine')
    expect(posted).toEqual([{ kind: 'wd-page-state', state: 'mine', edit: 1 }])
    push({ state: 'late', edit: 0 })
    expect(window.workerdeck!.state).toBe('mine')
    push({ state: 'newer', edit: 1 })
    expect(window.workerdeck!.state).toBe('newer')
  })

  it('escapes an error', () => {
    expect(errorPage(['<img onerror=1>'], page)).toContain('&lt;img onerror=1>')
  })
})
