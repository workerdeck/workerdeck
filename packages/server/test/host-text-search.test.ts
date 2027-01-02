import { execFileSync } from 'node:child_process'
import { request as httpRequest } from 'node:http'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  escapeGlob,
  replacementFor,
  searchGlobs,
  type HostSearchEvent,
  type HostSearchFile,
  type HostSearchRequest,
} from '@workerdeck/protocol'
import { createWorkerServer, type WorkerServer } from '../src/index.ts'
import { resolveRipgrep, searchText, type TextSearchLimits } from '../src/services/host-text-search.ts'

const rg = resolveRipgrep()

let box: string
let root: string
let running: WorkerServer | undefined

beforeAll(() => {
  box = realpathSync(mkdtempSync(join(tmpdir(), 'wd-search-')))
  root = join(box, 'project')
  mkdirSync(join(root, 'src', 'deep'), { recursive: true })
  mkdirSync(join(root, 'build'))
  mkdirSync(join(box, 'secrets'))
  writeFileSync(join(root, 'README.md'), '# Hello\nhello world\n')
  writeFileSync(join(root, 'src', 'index.ts'), 'export const hello = 1\nconst helloWorld = hello + 1\n')
  writeFileSync(join(root, 'src', 'deep', 'emoji.ts'), '// \u{1F600}\u{1F600} hello\n')
  writeFileSync(join(root, 'build', 'out.js'), 'hello from build\n')
  writeFileSync(join(root, '.gitignore'), 'build/\n')
  writeFileSync(join(root, '.env'), 'HELLO=1\n')
  writeFileSync(join(box, 'secrets', 'key.txt'), 'hello secret\n')
  symlinkSync(join(box, 'secrets'), join(root, 'escape'))
  execFileSync('git', ['init', '-q'], { cwd: root })
})

afterAll(() => {
  rmSync(box, { recursive: true, force: true })
})

afterEach(async () => {
  await running?.close()
  running = undefined
})

async function start(ripgrep?: string | false): Promise<string> {
  running = createWorkerServer({ allowUnauthenticated: true, hostFiles: { roots: [root], ripgrep } })
  const { port } = await running.listen(0, '127.0.0.1')
  return `http://127.0.0.1:${port}/v1`
}

async function search(base: string, request: Partial<HostSearchRequest>): Promise<HostSearchEvent[]> {
  const res = await fetch(`${base}/fs/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: root, ...request, excludes: ['**/.git', ...(request.excludes ?? [])] }),
  })
  expect(res.status).toBe(200)
  return (await res.text())
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as HostSearchEvent)
}

function filesOf(events: HostSearchEvent[]): HostSearchFile[] {
  return events.filter((e): e is HostSearchFile => e.type === 'file').sort((a, b) => a.relative.localeCompare(b.relative))
}

function done(events: HostSearchEvent[]): HostSearchEvent | undefined {
  return events.at(-1)
}

describe.skipIf(!rg)('POST /fs/search', () => {
  it('finds literal text case-insensitively by default, honouring .gitignore and skipping links', async () => {
    const base = await start()
    const events = await search(base, { query: 'hello' })
    expect(filesOf(events).map((f) => f.relative)).toEqual(['.env', 'README.md', 'src/deep/emoji.ts', 'src/index.ts'])
    expect(done(events)).toEqual({ type: 'done', files: 4, matches: 7, truncated: false })
    const readme = filesOf(events).find((f) => f.relative === 'README.md')!
    expect(readme.path).toBe(join(root, 'README.md'))
    expect(readme.lines.map((l) => [l.line, l.text, l.matches.map((m) => [m.column, m.endColumn, m.text])])).toEqual([
      [0, '# Hello', [[2, 7, 'Hello']]],
      [1, 'hello world', [[0, 5, 'hello']]],
    ])
  })

  it('reports columns in UTF-16 code units', async () => {
    const base = await start()
    const emoji = filesOf(await search(base, { query: 'hello' })).find((f) => f.relative === 'src/deep/emoji.ts')!
    expect(emoji.lines[0]!.matches[0]).toMatchObject({ line: 0, column: 8, endLine: 0, endColumn: 13 })
  })

  it('applies match case, whole word and regex', async () => {
    const base = await start()
    expect(done(await search(base, { query: 'Hello', matchCase: true }))).toMatchObject({ matches: 1 })
    expect(done(await search(base, { query: 'hello', wholeWord: true }))).toMatchObject({ matches: 6 })
    const regex = filesOf(await search(base, { query: 'hello(World)?\\b', isRegex: true, matchCase: true }))
    expect(regex.find((f) => f.relative === 'src/index.ts')!.lines[1]!.matches.map((m) => m.text)).toEqual(['helloWorld', 'hello'])
  })

  it('turns a bad regex into an error event', async () => {
    const base = await start()
    const [event] = await search(base, { query: '(unclosed', isRegex: true })
    expect(event).toMatchObject({ type: 'error' })
    expect((event as { message: string }).message).toMatch(/regex/i)
  })

  it('takes include and exclude globs as VS Code spells them', async () => {
    const base = await start()
    const included = await search(base, { query: 'hello', includes: searchGlobs('src') })
    expect(filesOf(included).map((f) => f.relative)).toEqual(['src/deep/emoji.ts', 'src/index.ts'])
    const excluded = await search(base, { query: 'hello', excludes: searchGlobs('deep, *.md') })
    expect(filesOf(excluded).map((f) => f.relative)).toEqual(['.env', 'src/index.ts'])
    const anchored = await search(base, { query: 'hello', includes: searchGlobs(`${root}/src/deep`, root) })
    expect(filesOf(anchored).map((f) => f.relative)).toEqual(['src/deep/emoji.ts'])
  })

  it('searches ignored files when ignore files are off, still without following links', async () => {
    const base = await start()
    const events = await search(base, { query: 'hello', useIgnoreFiles: false })
    expect(filesOf(events).map((f) => f.relative)).toEqual(['.env', 'build/out.js', 'README.md', 'src/deep/emoji.ts', 'src/index.ts'])
  })

  it('matches a literal query across lines', async () => {
    const base = await start()
    const [file] = filesOf(await search(base, { query: '# Hello\nhello' }))
    expect(file!.relative).toBe('README.md')
    expect(file!.lines[0]!.matches[0]).toMatchObject({ line: 0, column: 0, endLine: 1, endColumn: 5, text: '# Hello\nhello' })
  })

  it('stops at maxResults and says so', async () => {
    const base = await start()
    const events = await search(base, { query: 'hello', maxResults: 2 })
    expect(done(events)).toMatchObject({ type: 'done', matches: 2, truncated: true })
    expect(filesOf(events).flatMap((f) => f.lines.flatMap((l) => l.matches))).toHaveLength(2)
  })

  it('refuses paths outside the roots like every other /fs route', async () => {
    const base = await start()
    const res = await fetch(`${base}/fs/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: join(box, 'secrets'), query: 'hello' }),
    })
    expect(res.status).toBe(404)
    const through = await fetch(`${base}/fs/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: join(root, 'escape'), query: 'hello' }),
    })
    expect(through.status).toBe(404)
  })

  it('validates the query', async () => {
    const base = await start()
    for (const body of [{ query: '' }, { query: 'x', isRegex: 'yes' }, { query: 'x', includes: 'src' }]) {
      const res = await fetch(`${base}/fs/search`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: root, ...body }),
      })
      expect(res.status).toBe(400)
    }
  })
})

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=wd', '-c', 'user.email=wd@example.invalid', ...args], { cwd, stdio: 'ignore' })
}

async function statusOf(base: string, body: object, headers: Record<string, string> = {}): Promise<number> {
  const res = await fetch(`${base}/fs/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ query: 'hello', ...body }),
  })
  await res.text()
  return res.status
}

describe.skipIf(!rg)('the host file rules on /fs/search', () => {
  it('serves a linked worktree of an allowed root, and not one of a repository outside', async () => {
    const trees = join(box, 'trees')
    const repo = join(trees, 'allowed')
    const other = join(trees, 'other')
    for (const dir of [repo, other]) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'a.txt'), 'hello\n')
      git(dir, 'init', '-q')
      git(dir, 'add', '-A')
      git(dir, 'commit', '-qm', 'init')
      git(dir, 'worktree', 'add', '-q', `${dir}-linked`)
    }
    running = createWorkerServer({ allowUnauthenticated: true, allowedCwdRoots: [repo] })
    const { port } = await running.listen(0, '127.0.0.1')
    const base = `http://127.0.0.1:${port}/v1`
    const linked = filesOf(await search(base, { path: `${repo}-linked`, query: 'hello' }))
    expect(linked.map((f) => f.path)).toEqual([join(`${repo}-linked`, 'a.txt')])
    expect(await statusOf(base, { path: other })).toBe(404)
    expect(await statusOf(base, { path: `${other}-linked` })).toBe(404)
  })

  it('answers a path reached through a link in canonical paths', async () => {
    symlinkSync(join(root, 'src'), join(root, 'alias'))
    const base = await start()
    const events = await search(base, { path: join(root, 'alias'), query: 'helloWorld' })
    expect(filesOf(events).map((f) => f.path)).toEqual([join(root, 'src', 'index.ts')])
    rmSync(join(root, 'alias'))
  })

  it('refuses outside, missing and dotted paths alike, and a file', async () => {
    const base = await start()
    for (const path of [join(box, 'secrets'), join(box, 'absent'), `${root}/../secrets`, join(root, 'escape')]) {
      expect(`${path} ${await statusOf(base, { path })}`).toBe(`${path} 404`)
    }
    expect(await statusOf(base, { path: join(root, 'README.md') })).toBe(400)
    expect(await statusOf(base, { path: 'src' })).toBe(403)
    expect((await fetch(`${base}/fs/search`)).status).toBe(405)
  })

  it('is refused to a scoped principal', async () => {
    running = createWorkerServer({
      authenticate: (req) => (req.headers.authorization === 'Bearer op' ? {} : { scope: { tenant: 'a' } }),
      hostFiles: { roots: [root] },
    })
    const { port } = await running.listen(0, '127.0.0.1')
    const base = `http://127.0.0.1:${port}/v1`
    expect(await statusOf(base, { path: root }, { authorization: 'Bearer tenant' })).toBe(404)
    expect(await statusOf(base, { path: root }, { authorization: 'Bearer op' })).toBe(200)
  })

  it('refuses a search that cannot be passed to a process', async () => {
    const base = await start()
    expect(await statusOf(base, { path: root, query: 'a\0b' })).toBe(400)
    expect(await statusOf(base, { path: root, excludes: ['a\0b'] })).toBe(400)
    expect(await statusOf(base, { path: root, query: 'x'.repeat(40_000) })).toBe(400)
  })

  it('refuses more globs than a process can be given', async () => {
    const base = await start()
    expect(await statusOf(base, { path: root, excludes: Array.from({ length: 100_000 }, () => '') })).toBe(400)
    expect(await statusOf(base, { path: root, excludes: Array.from({ length: 1000 }, (_, i) => `**/x${i}`) })).toBe(200)
  })

  it('finds and measures matches in files with Windows line ends', async () => {
    const dir = join(root, 'crlf')
    mkdirSync(dir)
    try {
      writeFileSync(join(dir, 'w.txt'), 'zed\r\nzedbar\r\nend\r\n')
      const base = await start()
      const found = async (query: string, isRegex = true) =>
        filesOf(await search(base, { path: dir, query, isRegex })).flatMap((f) =>
          f.lines.flatMap((l) => l.matches.map((m) => [m.line, m.column, m.endLine, m.endColumn, m.text])),
        )
      expect(await found('zed$')).toEqual([[0, 0, 0, 3, 'zed']])
      expect(await found('zed.*')).toEqual([
        [0, 0, 0, 3, 'zed'],
        [1, 0, 1, 6, 'zedbar'],
      ])
      expect(await found('(?<!x)zed$')).toEqual([[0, 0, 0, 3, 'zed']])
      expect(await found('zed\\nzedbar$')).toEqual([[0, 0, 1, 6, 'zed\r\nzedbar']])
      expect(await found('zed\nzedbar', false)).toEqual([[0, 0, 1, 6, 'zed\r\nzedbar']])
      expect(await found('(?s)bar.(?-s)|\\nnever')).toEqual([[1, 3, 1, 6, 'bar']])
    } finally {
      rmSync(dir, { recursive: true })
    }
  })

  it('fills groups as ripgrep does, or not at all', () => {
    const file = join(box, 'line.txt')
    const check = (query: string, line: string, matchCase: boolean): 'same' | 'skipped' => {
      writeFileSync(file, `${line}\n`)
      const flags = ['--no-config', '--no-filename', '--crlf', '--engine', 'auto', matchCase ? '--case-sensitive' : '--ignore-case']
      const run = (replace: string) =>
        execFileSync(rg!, [...flags, '--only-matching', '--replace', replace, '--regexp', query, file], { encoding: 'utf8' }).split(
          '\n',
        )[0]!
      const [whole, one, two] = run('$0\u0001$1\u0001$2\u0001').split('\u0001')
      const index = line.indexOf(whole!)
      const ours = replacementFor(whole!, { query, isRegex: true, matchCase, replace: '$1\u0001' }, { text: line, index })
      if (ours === undefined) {
        return 'skipped'
      }
      expect(`${query}: ${ours}`).toBe(`${query}: ${one}\u0001`)
      if (/\((?!\?).*\((?!\?)/.test(query)) {
        expect(replacementFor(whole!, { query, isRegex: true, matchCase, replace: '$2' }, { text: line, index })).toBe(two)
      }
      return 'same'
    }
    const cases: [string, string, 'same' | 'skipped'][] = [
      ['name: (\\w+)(.*)', 'name: Jos\u00e9 Garc\u00eda', 'skipped'],
      ['name: (.*?) (.*)', 'name: Jos\u00e9 Garc\u00eda', 'same'],
      ['n: (\\d+)(.*)', 'n: 1\u0661x', 'skipped'],
      ['(.+?)\\b(.*)', 'a\u00e9 b', 'skipped'],
      ['a(\\s*)(.*)', 'a \ufeffb', 'skipped'],
      ['a(.*)(x?)', 'a\u2028b', 'skipped'],
      ['name: ([[:alpha:]]*)(.*)', 'name: hello', 'skipped'],
      ['([a-z&&b]*)(.*)', 'bca', 'skipped'],
      ['([^]a[b]*)(.*)', 'xyz', 'skipped'],
      ['((a)|b)+', 'ab', 'skipped'],
      ['(a*)+(b?)', 'aab', 'skipped'],
      ['(?<=(\\d{1,3})-)(\\w+)', '12-ab', 'skipped'],
      ['(?i:(A))(b)', 'ab', 'skipped'],
      ['\\p{Lu}(.)', 'Ab', 'skipped'],
      ['^(.*?)?.*$', 'SK-.Sk', 'skipped'],
      ['^(?:-?[\\w-]??|\\s)+(.+?)$', '1aaSaK', 'skipped'],
      ['(?:\\x61*)+(.*)', 'aab', 'skipped'],
      ['(?:\u{1f600}*|b)?(.*)', 'bc', 'skipped'],
      ['(?:(?=a)|b)?(.*)', 'ab', 'skipped'],
      ['(?<n>a*)?(.*)', 'ab', 'skipped'],
      ['(foo)?(bar)', 'foobar', 'same'],
      ['key(: \\w+)?(;)', 'key: a;', 'same'],
      ['(?:a|b)+(c)', 'abc', 'same'],
      ['(?:(?:a|\\x62{1,2})x?)+(c)', 'abxc', 'same'],
      ['(\\w+)-(\\w+)', 'alpha-beta', 'same'],
      ['foo\\((.*?), (.*?)\\)', 'foo(a, b)', 'same'],
      ['(a)?(b)', 'b', 'same'],
      ['(?:x|(y))(z)', 'xz', 'same'],
      ['([^"\\]]+)"(\\s*)', 'ab" ', 'same'],
      ['(k)(.)', '\u212aa', 'same'],
    ]
    for (const [query, line, verdict] of cases) {
      expect(`${query} ${check(query, line, false)}`).toBe(`${query} ${verdict}`)
    }
    expect(check('(\\w+)-(\\w+)', 'Alpha-beta', true)).toBe('same')
  })

  it('does not widen a class that holds a newline', async () => {
    const dir = join(root, 'class')
    mkdirSync(dir)
    try {
      writeFileSync(join(dir, 'c.txt'), 'a(?:)\n\nb\n')
      const events = await search(await start(), { path: dir, query: '[[:space:]\\n]+', isRegex: true })
      const matches = filesOf(events).flatMap((f) => f.lines.flatMap((l) => l.matches.map((m) => m.text)))
      expect(matches.join('')).toMatch(/^\s+$/)
    } finally {
      rmSync(dir, { recursive: true })
    }
  })

  it('counts files whose match is not UTF-8 text', async () => {
    const dir = join(root, 'latin')
    mkdirSync(dir)
    try {
      const line = Buffer.from('needle caf\xe9\n', 'latin1')
      writeFileSync(join(dir, 'l.txt'), Buffer.concat([line, line]))
      writeFileSync(join(dir, 'u.txt'), 'needle\n')
      const events = await search(await start(), { path: dir, query: 'needle' })
      expect(done(events)).toEqual({ type: 'done', files: 1, matches: 1, truncated: false, skipped: 1 })
    } finally {
      rmSync(dir, { recursive: true })
    }
  })

  it('anchors a folder and reads its name literally', async () => {
    const dir = join(root, 'globs')
    for (const folder of ['[id]', 'i', '!odd', 'a,b', 'x/[id]']) {
      mkdirSync(join(dir, folder), { recursive: true })
      writeFileSync(join(dir, folder, 'f.txt'), 'needle\n')
    }
    try {
      const base = await start()
      const under = async (folder: string) =>
        filesOf(await search(base, { path: dir, query: 'needle', includes: searchGlobs(`./${escapeGlob(folder)}`) })).map((f) => f.relative)
      for (const folder of ['[id]', '!odd', 'a,b']) {
        expect(await under(folder)).toEqual([`${folder}/f.txt`])
      }
      const without = await search(base, { path: dir, query: 'needle', excludes: searchGlobs(`./${escapeGlob('[id]')}`) })
      expect(filesOf(without).map((f) => f.relative)).toContain('x/[id]/f.txt')
    } finally {
      rmSync(dir, { recursive: true })
    }
  })

  it('takes a query that looks like an option as text', async () => {
    const base = await start()
    expect(done(await search(base, { query: '--files' }))).toEqual({ type: 'done', files: 0, matches: 0, truncated: false })
  })
})

describe.skipIf(process.platform === 'win32')('search limits', () => {
  const limits: TextSearchLimits = { timeoutMs: 5000, outputChars: 1000, recordBytes: 500 }

  function fakeRg(name: string, body: string): string {
    const path = join(box, name)
    writeFileSync(path, `#!${process.execPath}\nconst put = (o) => console.log(JSON.stringify(o))\n${body}\n`)
    chmodSync(path, 0o755)
    return path
  }

  function match(text: string): string {
    return `put({type:'match',data:{path:{text:'./a'},lines:{text:${text}},line_number:1,submatches:[{start:0,end:${text}.length}]}})`
  }

  async function run(bin: string, over: Partial<TextSearchLimits> = {}): Promise<HostSearchEvent[]> {
    const events: HostSearchEvent[] = []
    for await (const event of searchText(bin, root, { query: 'x' }, new AbortController().signal, { ...limits, ...over })) {
      events.push(event)
    }
    return events
  }

  const begin = `put({type:'begin',data:{path:{text:'./a'}}})`

  it('stops a search that runs too long and keeps what it found', async () => {
    const bin = fakeRg('slow', `${begin};${match("'hit'")};setInterval(() => {}, 1000)`)
    const events = await run(bin, { timeoutMs: 700 })
    expect(filesOf(events)).toHaveLength(1)
    expect(done(events)).toEqual({ type: 'done', files: 1, matches: 1, truncated: true })
  })

  it('stops at the output limit', async () => {
    const bin = fakeRg('loud', `${begin};for (let i = 0; i < 100; i++) ${match("'y'.repeat(200)")}`)
    expect(done(await run(bin))).toEqual({ type: 'done', files: 1, matches: 3, truncated: true })
  })

  it('skips a record over the limit and goes on', async () => {
    const bin = fakeRg('wide', `${begin};${match("'z'.repeat(5000)")};${match("'hit'")};put({type:'end',data:{path:{text:'./a'}}})`)
    const events = await run(bin)
    expect(filesOf(events)[0]!.lines.map((l) => l.text)).toEqual(['hit'])
    expect(done(events)).toMatchObject({ matches: 1, truncated: true })
  })

  it('kills ripgrep when the request is closed', async () => {
    const pidFile = join(box, 'pid')
    const bin = fakeRg(
      'endless',
      `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));setInterval(() => {}, 1000)`,
    )
    const base = await start(bin)
    const closing = new AbortController()
    const request = fetch(`${base}/fs/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: root, query: 'x' }),
      signal: closing.signal,
    }).catch(() => undefined)
    await vi.waitFor(() => expect(existsSync(pidFile) && readFileSync(pidFile, 'utf8')).toMatch(/^\d+$/), 5000)
    const pid = Number(readFileSync(pidFile, 'utf8'))
    expect(() => process.kill(pid, 0)).not.toThrow()
    closing.abort()
    await request
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), 5000)
  })

  it('kills ripgrep when a client that stopped reading goes away', async () => {
    const pidFile = join(box, 'pid-full')
    const endless = `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
const text = 'y'.repeat(20000)
const write = () => { while (process.stdout.write(JSON.stringify({type:'begin',data:{path:{text:'./a'}}}) + '\\n' + JSON.stringify({type:'match',data:{path:{text:'./a'},lines:{text},line_number:1,submatches:[{start:0,end:text.length}]}}) + '\\n' + JSON.stringify({type:'end',data:{path:{text:'./a'}}}) + '\\n')) {} process.stdout.once('drain', write) }
write()`
    const base = await start(fakeRg('flood', endless))
    const client = httpRequest(`${base}/fs/search`, { method: 'POST', headers: { 'content-type': 'application/json' } })
    client.on('error', () => {})
    const response = new Promise<void>((resolve) => client.on('response', (res) => resolve(void res.pause())))
    client.end(JSON.stringify({ path: root, query: 'x' }))
    await response
    const pid = Number(readFileSync(pidFile, 'utf8'))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(() => process.kill(pid, 0)).not.toThrow()
    client.destroy()
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), 5000)
  })

  it('reports no results, not a failure, when only some files were unreadable', async () => {
    expect(await run(fakeRg('partial', 'process.exit(2)'))).toEqual([{ type: 'done', files: 0, matches: 0, truncated: false }])
  })
})

describe('search availability', () => {
  it('says so on /fs/roots and answers 501 when ripgrep is off', async () => {
    const base = await start(false)
    const roots = (await (await fetch(`${base}/fs/roots`)).json()) as { canSearch?: boolean }
    expect(roots.canSearch).toBe(false)
    const res = await fetch(`${base}/fs/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: root, query: 'hello' }),
    })
    expect(res.status).toBe(501)
  })
})
