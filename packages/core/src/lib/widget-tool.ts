import { WIDGET_MAX_HEIGHT } from '@workerdeck/protocol'
import { z } from 'zod'
import { defineToolFamily, lateBoundDirectory } from './gateway-tools.ts'
import { WIDGET_GUIDE } from './widget-guide.ts'

const show = z.strictObject({
  title: z.string().min(1).max(120).describe('Short name shown on the row.'),
  files: z.record(z.string(), z.string()).optional().describe('Relative paths mapped to text, for small widgets.'),
  dir: z.string().optional().describe('Absolute path of a folder to copy instead, for larger widgets or ones you will refine.'),
  assets: z
    .record(z.string(), z.string())
    .optional()
    .describe('Relative paths mapped to absolute paths of files on this machine to copy in, such as images.'),
  panel: z
    .strictObject({ name: z.string().min(1), scope: z.enum(['project', 'personal']) })
    .optional()
    .describe('Draw with the files and the live state of this custom panel. Needs `entry`.'),
  entry: z.string().optional().describe('The script or HTML file to run. Default: index.tsx, index.jsx, index.ts, index.js or index.html.'),
  props: z.record(z.string(), z.unknown()).optional().describe('JSON the widget reads with useWidgetProps().'),
  height: z.number().int().min(20).max(WIDGET_MAX_HEIGHT).optional().describe('Expected height in pixels, to reserve the space.'),
  id: z.string().optional().describe('Update this widget where it stands. Files you leave out stay as they are.'),
})

export type WidgetRequest = z.infer<typeof show>

export interface WidgetDirectory {
  show(from: string, request: WidgetRequest): Promise<string>
}

export const WIDGET_TOOL_SHAPES = {
  widget_guide: {
    description: 'Read this first to draw an interactive widget (React or HTML) inside this chat, such as a chart, a comparison or a form.',
    shape: {},
  },
  widget_show: {
    description: 'Draw an interactive widget in the chat, in the row of this call, or update one by id. Read widget_guide first.',
    shape: show.shape,
    strict: true,
  },
} as const

export const WIDGET_TOOLS = defineToolFamily<typeof WIDGET_TOOL_SHAPES, WidgetDirectory>(WIDGET_TOOL_SHAPES, {
  widget_guide: async () => ({ text: WIDGET_GUIDE, isError: false }),
  widget_show: async (directory, from, input) => ({ text: await directory.show(from, input), isError: false }),
})

export function widgetDirectoryHandle(own: () => WidgetDirectory | undefined): WidgetDirectory {
  return lateBoundDirectory<WidgetDirectory>(['show'], own, 'widgets are not available on this gateway')
}
