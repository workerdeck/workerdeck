import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { companionManifest, companionVsix, panelId } from '../src/panel-companion.ts'
import { parsePanelManifest } from '@workerdeck/protocol'

const BOARD = '{"title":"Board <1>","icon":"project","actions":[{"id":"add","title":"Add","icon":"add"}],"badge":2}'

describe('parsePanelManifest', () => {
  it('fills defaults', () => {
    expect(parsePanelManifest('{}', 'kanban')).toMatchObject({ title: 'kanban', icon: 'window', location: 'panel', entry: 'index.html' })
  })

  it('refuses what VS Code or the panel folder could not hold', () => {
    for (const [json, reason] of [
      ['[]', 'object'],
      ['{"entry":"../index.html"}', 'panel folder'],
      ['{"location":"editor"}', 'location'],
      ['{"icon":"a) $(b"}', 'codicon'],
      ['{"actions":[{"id":"a b","title":"x"}]}', 'actions'],
      ['{"actions":[{"id":"__more","title":"x"}]}', 'actions'],
    ] as const) {
      expect(() => parsePanelManifest(json, 'k')).toThrow(reason)
    }
  })
})

describe('panelId', () => {
  it('keeps every folder apart', () => {
    expect(panelId('/a/My Board')).toMatch(/^my-board-[0-9a-f]{10}$/)
    expect(panelId('/a/board')).not.toBe(panelId('/b/board'))
    expect(panelId('/a/my-board')).not.toBe(panelId('/a/my_board'))
  })
})

describe('companion', () => {
  const panel = parsePanelManifest(BOARD, 'board')

  it('changes its hash with the declaration, not with live fields', () => {
    const hash = (over: object) => companionManifest('board', '/p', { ...panel, ...over }, '1.0.1').workerdeckPanel.hash
    expect(hash({ badge: 9, description: 'x' })).toBe(hash({}))
    expect(hash({ title: 'Other' })).not.toBe(hash({}))
  })

  it('packs a zip that unzip accepts and that declares no code', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wd-panel-'))
    try {
      const file = join(dir, 'a.vsix')
      writeFileSync(file, companionVsix(companionManifest('board', '/p', panel, '1.0.1')))
      expect(execFileSync('unzip', ['-t', file], { encoding: 'utf8' })).toContain('No errors')
      const manifest = JSON.parse(execFileSync('unzip', ['-p', file, 'extension/package.json'], { encoding: 'utf8' }))
      expect(manifest).toMatchObject({ name: 'board', publisher: 'workerdeck-panels', version: '1.0.1' })
      expect(manifest).not.toHaveProperty('main')
      expect(manifest).not.toHaveProperty('browser')
    } finally {
      rmSync(dir, { recursive: true })
    }
  })
})
