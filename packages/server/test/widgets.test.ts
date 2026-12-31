import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionInfo } from '@workerdeck/protocol'
import { widgetMarkOf } from '@workerdeck/protocol'
import { WidgetService } from '../src/services/widgets.ts'

let root: string
let cwd: string
let info: Pick<SessionInfo, 'cwd' | 'scope'>
let service: WidgetService

const one = { title: 'Choice', files: { 'index.tsx': 'first', 'lib/a.ts': 'a' } }

function make(options: { reportWaitMs?: number; maxSessionBytes?: number } = {}): WidgetService {
  return new WidgetService(() => info, { dir: join(root, 'widgets'), stateDir: root, roots: () => null, reportWaitMs: 1, ...options })
}

function text(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).map(([name, data]) => [name, Buffer.from(data, 'base64').toString()]))
}

async function show(request: Parameters<WidgetService['show']>[1]): Promise<{ id: string; version: number; text: string }> {
  const answer = await service.show('s', request)
  return { ...widgetMarkOf('mcp__workerdeck__widget_show', answer)!, text: answer }
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'wd-widget-')))
  cwd = join(root, 'repo')
  mkdirSync(join(cwd, '.git'), { recursive: true })
  info = { cwd }
  service = make()
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('widgets', () => {
  it('stores a widget and updates it in place, keeping state, props and unnamed files', async () => {
    const first = await show({ ...one, props: { a: 1 }, height: 90 })
    expect(first).toMatchObject({ version: 1 })
    await service.patch('s', first.id, { state: { version: 1, value: { picked: 2 } }, height: 120 })
    const second = await show({ title: 'Better', id: first.id, files: { 'index.tsx': 'second' } })
    expect(second).toMatchObject({ id: first.id, version: 2 })
    const widget = service.read('s', first.id)!
    expect(widget).toEqual({
      id: first.id,
      version: 2,
      title: 'Better',
      entry: 'index.tsx',
      props: { a: 1 },
      state: { picked: 2 },
      height: 120,
    })
    expect(text(service.files('s', widget))).toEqual({ 'index.tsx': 'second', 'lib/a.ts': 'a' })
    expect(service.list('s')).toEqual([{ id: first.id, version: 2, title: 'Better', createdAt: expect.any(Number), height: 120 }])
    expect(service.list('other')).toEqual([])
    service.drop('s')
    expect(service.read('s', first.id)).toBeUndefined()
  })

  it('answers with what the window reported about this version', async () => {
    service = make({ reportWaitMs: 5000 })
    const pending = show(one)
    await vi.waitFor(() => expect(service.list('s')).toHaveLength(1))
    const { id } = service.list('s')[0]!
    await service.patch('s', id, { report: { version: 0, errors: ['stale'] } })
    await service.patch('s', id, { report: { version: 1, errors: ['index.tsx: boom'] } })
    expect((await pending).text).toContain('boom')
    service = make()
    expect((await show(one)).text).toContain('No VS Code window')
  })

  it('tells a widget that only compiled from one that was drawn', async () => {
    service = make({ reportWaitMs: 60 })
    const report = async (...reports: { errors: string[]; built?: boolean }[]) => {
      const known = new Set(service.list('s').map(({ id }) => id))
      const pending = show(one)
      await vi.waitFor(() => expect(service.list('s').length).toBeGreaterThan(known.size))
      const { id } = service.list('s').find((widget) => !known.has(widget.id))!
      for (const each of reports) {
        await service.patch('s', id, { report: { version: 1, ...each } })
      }
      return (await pending).text
    }
    expect(await report({ errors: [], built: true })).toContain('compiled without errors')
    expect(await report({ errors: [], built: true }, { errors: [] })).toContain('drawn without errors')
    expect(await report({ errors: ['boom'] }, { errors: [], built: true })).toContain('boom')

    const { id } = service.list('s')[0]!
    const update = show({ ...one, id })
    await vi.waitFor(() => expect(service.read('s', id)?.version).toBe(2))
    await service.patch('s', id, { report: { version: 2, errors: [], built: true } })
    await service.patch('s', id, { report: { version: 1, errors: ['late'] } })
    expect((await update).text).toContain('compiled without errors')
  })

  it('copies a folder and assets, but no links and nothing outside the project', async () => {
    const dir = join(cwd, 'draft')
    mkdirSync(join(dir, 'node_modules'), { recursive: true })
    writeFileSync(join(dir, 'index.html'), '<p>')
    writeFileSync(join(dir, '.env'), 'secret')
    writeFileSync(join(dir, 'node_modules', 'x.js'), 'x')
    writeFileSync(join(cwd, 'shot.png'), 'png')
    symlinkSync(join(cwd, 'shot.png'), join(dir, 'link.png'))
    const { id } = await show({ title: 'Page', dir, assets: { 'before.png': join(cwd, 'shot.png') } })
    expect(text(service.files('s', service.read('s', id)!))).toEqual({ 'index.html': '<p>', 'before.png': 'png' })
    await expect(show({ title: 'Page', dir: '/etc' })).rejects.toThrow('no folder')
    await expect(show({ ...one, assets: { 'a.txt': '/etc/hosts' } })).rejects.toThrow('no file')
  })

  it('draws a piece of a panel on that panel\u2019s own state', async () => {
    const panel = join(cwd, '.workerdeck-panels', 'board')
    mkdirSync(panel, { recursive: true })
    writeFileSync(join(panel, 'panel.json'), '{}')
    writeFileSync(join(panel, 'card.tsx'), 'card')
    writeFileSync(join(panel, 'state.json'), '{"cards":1}')
    const piece = { title: 'Card', panel: { name: 'board', scope: 'project' as const } }
    await expect(show(piece)).rejects.toThrow('needs an entry')
    const { id } = await show({ ...piece, entry: 'card.tsx' })
    expect(service.read('s', id)).toMatchObject({ state: { cards: 1 } })
    expect(service.read('s', id)).not.toHaveProperty('panel')
    expect(Object.keys(service.files('s', service.read('s', id)!))).not.toContain('state.json')
    await service.patch('s', id, { state: { version: 1, value: { cards: 2 } } })
    expect(JSON.parse(readFileSync(join(panel, 'state.json'), 'utf8'))).toEqual({ cards: 2 })
    rmSync(panel, { recursive: true })
    await expect(service.patch('s', id, { state: { version: 1, value: 1 } })).rejects.toThrow('gone')
    expect(existsSync(panel)).toBe(false)
  })

  it('refuses bad paths, a missing entry, unknown ids and scoped sessions', async () => {
    for (const path of ['../out.tsx', '/tmp/x.tsx', 'a\\b.tsx']) {
      await expect(show({ title: 'x', files: { 'index.tsx': '', [path]: '' } })).rejects.toThrow()
      await expect(show({ ...one, assets: { [path]: join(cwd, 'x') } })).rejects.toThrow()
    }
    await expect(show({ title: 'x', files: { 'other.tsx': '' } })).rejects.toThrow('Name the entry')
    await expect(show({ ...one, id: 'w-000000000000' })).rejects.toThrow('no widget')
    await expect(show({ ...one, id: '../../x' })).rejects.toThrow('no widget')
    info = { cwd, scope: { tenant: 'a' } as never }
    await expect(show(one)).rejects.toThrow('unscoped')
  })

  it('keeps a late save of an older version out of the panel a newer one shows', async () => {
    for (const name of ['a', 'b']) {
      const panel = join(cwd, '.workerdeck-panels', name)
      mkdirSync(panel, { recursive: true })
      writeFileSync(join(panel, 'panel.json'), '{}')
      writeFileSync(join(panel, 'card.tsx'), 'card')
      writeFileSync(join(panel, 'state.json'), JSON.stringify(name))
    }
    const piece = (name: string) => ({ title: 'Card', entry: 'card.tsx', panel: { name, scope: 'project' as const } })
    const { id } = await show(piece('a'))
    await show({ ...piece('b'), id })
    await service.patch('s', id, { state: { version: 1, value: 'late' } })
    expect(service.read('s', id)?.state).toBe('b')
    await service.patch('s', id, { state: { version: 2, value: 'now' } })
    expect(service.read('s', id)?.state).toBe('now')
  })

  it('follows no link that took the place of a panel or its state', async () => {
    const panels = join(cwd, '.workerdeck-panels')
    const panel = join(panels, 'a')
    mkdirSync(panel, { recursive: true })
    writeFileSync(join(panel, 'panel.json'), '{}')
    writeFileSync(join(panel, 'card.tsx'), 'card')
    writeFileSync(join(root, 'secret.json'), '"secret"')
    symlinkSync(join(root, 'secret.json'), join(panel, 'state.json'))
    const { id } = await show({ title: 'Card', entry: 'card.tsx', panel: { name: 'a', scope: 'project' } })
    expect(service.read('s', id)?.state).toBeUndefined()
    const elsewhere = join(root, 'elsewhere')
    mkdirSync(join(elsewhere, 'a'), { recursive: true })
    rmSync(panels, { recursive: true })
    symlinkSync(elsewhere, panels)
    await expect(service.patch('s', id, { state: { version: 1, value: 1 } })).rejects.toThrow('gone')
    expect(existsSync(join(elsewhere, 'a', 'state.json'))).toBe(false)
  })

  it('refuses assets over the limit and names that would be lost', async () => {
    writeFileSync(join(cwd, 'big.bin'), Buffer.alloc(17 * 1024 * 1024))
    const twice = { 'a.bin': join(cwd, 'big.bin'), 'b.bin': join(cwd, 'big.bin') }
    await expect(show({ ...one, assets: twice })).rejects.toThrow('32 MiB')
    await expect(show({ title: 'x', files: { 'index.tsx': '', '.data.json': '{}' } })).rejects.toThrow('left out')
  })

  it('weighs a session again after many small saves', async () => {
    service = make({ maxSessionBytes: 5 * 1024 * 1024 })
    const old = await show(one)
    const busy = await show({ ...one, title: 'Busy' })
    await service.patch('s', old.id, { state: { version: 1, value: 'x'.repeat(3 * 1024 * 1024) } })
    await service.patch('s', busy.id, { state: { version: 1, value: 'y'.repeat(3 * 1024 * 1024) } })
    expect(service.read('s', old.id)).toBeUndefined()
    expect(service.read('s', busy.id)).toBeDefined()
  })

  it('drops the oldest widgets over the budget of a session', async () => {
    service = make({ maxSessionBytes: 300 })
    const first = await show({ title: 'a', files: { 'index.js': 'x'.repeat(200) } })
    const second = await show({ title: 'b', files: { 'index.js': 'y'.repeat(200) } })
    expect(service.read('s', first.id)).toBeUndefined()
    expect(service.read('s', second.id)).toBeDefined()
  })
})
