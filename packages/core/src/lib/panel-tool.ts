import { z } from 'zod'
import { defineToolFamily, lateBoundDirectory, type GatewayToolOutput } from './gateway-tools.ts'
import { PANEL_GUIDE } from './panel-guide.ts'

const target = z.strictObject({ name: z.string().min(1).describe('One folder name.'), scope: z.enum(['project', 'personal']) })
const save = target.extend({
  manifest: z.record(z.string(), z.unknown()).optional().describe('panel.json object, required on first save.'),
  files: z.record(z.string(), z.string()).optional().describe('Relative paths mapped to text. Unlisted files stay unchanged.'),
})

export type PanelRequest = { kind: 'list' } | ({ kind: 'save' } & z.infer<typeof save>) | ({ kind: 'remove' } & z.infer<typeof target>)
export interface PanelDirectory {
  perform(from: string, request: PanelRequest): Promise<string>
}

export const PANEL_TOOL_SHAPES = {
  panel_guide: { description: 'Read this first to build a custom WorkerDeck panel in VS Code, for example a Kanban board.', shape: {} },
  panel_list: { description: 'List project and personal VS Code panels with manifest and runtime errors.', shape: {} },
  panel_save: { description: 'Create or update a VS Code panel on this machine. Read panel_guide first.', shape: save.shape, strict: true },
  panel_remove: { description: 'Delete a VS Code panel folder including its files and state.', shape: target.shape, strict: true },
} as const

export const PANEL_TOOLS = defineToolFamily<typeof PANEL_TOOL_SHAPES, PanelDirectory>(PANEL_TOOL_SHAPES, {
  panel_guide: async () => ({ text: PANEL_GUIDE, isError: false }),
  panel_list: (directory, from) => perform(directory, from, { kind: 'list' }),
  panel_save: (directory, from, input) => perform(directory, from, { kind: 'save', ...input }),
  panel_remove: (directory, from, input) => perform(directory, from, { kind: 'remove', ...input }),
})

async function perform(directory: PanelDirectory, from: string, request: PanelRequest): Promise<GatewayToolOutput> {
  return { text: await directory.perform(from, request), isError: false }
}

export function panelWrite(name: string): boolean {
  return name === 'panel_save' || name === 'panel_remove'
}

export function panelDirectoryHandle(own: () => PanelDirectory | undefined): PanelDirectory {
  return lateBoundDirectory<PanelDirectory>(['perform'], own, 'panels are not available on this gateway')
}
