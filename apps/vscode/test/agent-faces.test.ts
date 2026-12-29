import type { SessionInfo } from '@workerdeck/protocol'
import { expect, it, vi } from 'vitest'
import { AgentFaceIcons } from '../src/agent-faces.ts'

const files = vi.hoisted(() => new Map<string, string>())
vi.mock('vscode', () => ({
  Uri: { file: (path: string) => path, joinPath: (base: string, path: string) => base + '/' + path },
  EventEmitter: class {
    fire() {}
    dispose() {}
  },
  workspace: {
    fs: {
      createDirectory: async () => {},
      writeFile: async (path: string, bytes: Uint8Array) => {
        files.set(path, new TextDecoder().decode(bytes))
      },
    },
  },
}))

it('writes a standalone SVG for both themes even without a stored face', async () => {
  const icons = new AgentFaceIcons({ scheme: 'vscode-userdata', fsPath: 'storage' } as import('vscode').Uri)
  const info = { id: 's', agent: { id: 'a', name: 'A' } } as SessionInfo
  expect(icons.iconFor(info)).toBeUndefined()
  await vi.waitFor(() => expect(files.size).toBe(2))
  const icon = icons.iconFor(info)!
  for (const theme of ['light', 'dark'] as const) {
    expect(String(icon[theme])).toMatch(/^storage\/agent-faces\//)
    const svg = files.get(String(icon[theme]))!
    expect(svg.match(/xmlns=/g)).toHaveLength(1)
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"')
    expect(svg).not.toContain('var(')
  }
  expect(new Set(files.values()).size).toBe(2)
  icons.dispose()
})
