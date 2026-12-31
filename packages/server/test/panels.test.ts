import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PanelService } from '../src/services/panels.ts'

let root: string
let cwd: string
let dir: string
let service: PanelService
const save = {
  kind: 'save',
  scope: 'project',
  name: 'board',
  manifest: { title: 'Board', entry: 'main.tsx' },
  files: { 'main.tsx': 'initial' },
} as const
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'wd-panel-')))
  cwd = join(root, 'src')
  mkdirSync(cwd)
  mkdirSync(join(root, '.git'))
  dir = join(root, '.workerdeck-panels', 'board')
  service = new PanelService(() => ({ cwd }))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('updates just the named files at the checkout root and removes the panel', async () => {
  await expect(service.perform('a', save)).resolves.toContain('same machine')
  writeFileSync(join(dir, 'state.json'), 'saved')
  await service.perform('a', { ...save, manifest: undefined, files: { 'main.tsx': 'next', 'src/util.ts': 'ok' } })
  expect(readFileSync(join(dir, 'state.json'), 'utf8')).toBe('saved')
  expect(readFileSync(join(dir, 'main.tsx'), 'utf8')).toBe('next')
  expect(await service.perform('a', { kind: 'list' })).toContain('Board')
  await service.perform('a', { kind: 'remove', name: 'board', scope: 'project' })
  expect(existsSync(dir)).toBe(false)
})

it('removes old reports and waits for the personal panel to load', async () => {
  service = new PanelService(() => ({ cwd }), root)
  dir = join(root, 'panels', 'board')
  mkdirSync(dir, { recursive: true })
  const reports = join(root, 'panel-reports')
  mkdirSync(reports)
  const file = join(reports, createHash('sha256').update(dir).digest('hex').slice(0, 16) + '.json')
  writeFileSync(file, 'old')
  const result = service.perform('a', { ...save, scope: 'personal' })
  await vi.waitFor(() => expect(existsSync(file)).toBe(false))
  writeFileSync(file, JSON.stringify({ dir, at: 1, errors: ['stale'] }))
  setTimeout(() => writeFileSync(file, JSON.stringify({ dir, at: Date.now(), errors: ['compile failed'] })), 160)
  expect(await result).toContain('compile failed')
  expect(await service.perform('a', { kind: 'list' })).toContain('compile failed')
})

it('serializes saves through report delivery and removes only after the last save', async () => {
  service = new PanelService(() => ({ cwd }), root)
  const reports = join(root, 'panel-reports')
  mkdirSync(reports)
  const file = join(reports, createHash('sha256').update(dir).digest('hex').slice(0, 16) + '.json')
  const first = service.perform('a', save)
  const next = service.perform('b', { ...save, files: { 'main.tsx': 'next' } })
  const remove = service.perform('a', { kind: 'remove', scope: 'project', name: save.name })
  const entry = join(dir, 'main.tsx')
  await vi.waitFor(() => expect(readFileSync(entry, 'utf8')).toBe('initial'))
  writeFileSync(file, JSON.stringify({ dir, at: Date.now(), errors: ['first report'] }))
  expect(await first).toContain('first report')
  await vi.waitFor(() => expect(readFileSync(entry, 'utf8')).toBe('next'))
  expect(existsSync(file)).toBe(false)
  writeFileSync(file, JSON.stringify({ dir, at: Date.now(), errors: ['second report'] }))
  const saved = await next
  expect(saved).toContain('second report')
  expect(saved).toContain('panel_list')
  await remove
  expect(existsSync(dir)).toBe(false)
})

it('preflights every path and manifest before creating anything', async () => {
  for (const path of ['../out', '/tmp/out', 'C:/out', 'x\\y', 'panel.json', 'Panel.JSON', 'main.tsx/child', 'src/../a']) {
    await expect(service.perform('a', { ...save, files: { ...save.files, [path]: 'bad' } })).rejects.toThrow()
  }
  for (const input of [
    { name: '..' },
    { name: 'a/b' },
    { manifest: undefined },
    { manifest: { location: 'elsewhere' } },
    { files: {} as Record<string, string> },
    { files: { 'main.tsx': 'x'.repeat(2097153) } },
  ]) {
    await expect(service.perform('a', { ...save, ...input })).rejects.toThrow()
  }
  expect(existsSync(dir)).toBe(false)
})

it('rejects symlink roots, folders and nested paths without changing earlier files', async () => {
  for (const path of [join(root, '.workerdeck-panels'), dir]) {
    symlinkSync(cwd, path)
    await expect(service.perform('a', save)).rejects.toThrow()
    await expect(service.perform('a', { ...save, kind: 'remove' })).rejects.toThrow()
    rmSync(path)
    mkdirSync(path)
  }
  await service.perform('a', save)
  symlinkSync(cwd, join(dir, 'link'))
  await expect(service.perform('a', { ...save, files: { 'main.tsx': 'changed', 'link/out': 'bad' } })).rejects.toThrow()
  expect(readFileSync(join(dir, 'main.tsx'), 'utf8')).toBe('initial')
  expect(existsSync(join(cwd, 'out'))).toBe(false)
})

it('checks live scope and plan mode', async () => {
  for (const info of [
    { cwd, scope: {} },
    { cwd, permissionMode: 'plan' as const },
  ]) {
    await expect(new PanelService(() => info).perform('a', save)).rejects.toThrow()
  }
})
