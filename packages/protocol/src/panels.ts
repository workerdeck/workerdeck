export type PanelItem = { id: string; title: string; icon?: string; description?: string }
export type PanelLocation = 'panel' | 'sidebar' | 'secondarySidebar'

export type PanelManifest = {
  title: string
  icon: string
  location: PanelLocation
  description?: string
  badge?: number
  entry: string
  actions: PanelItem[]
  more: PanelItem[]
}

// Beside a repo's files and committed with them; `.workerdeck/` is gitignored and holds private state.
export const PROJECT_PANELS_DIR = '.workerdeck-panels'

const LOCATIONS: PanelLocation[] = ['panel', 'sidebar', 'secondarySidebar']

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function icon(value: unknown): string | undefined {
  const name = text(value)
  if (name !== undefined && !/^[a-z0-9-]+$/.test(name)) {
    throw new Error(`"${name}" is not a codicon name`)
  }
  return name
}

function items(value: unknown, field: string): PanelItem[] {
  if (value === undefined) {
    return []
  }
  if (!Array.isArray(value)) {
    throw new Error(`${field} must be a list`)
  }
  return value.map((entry) => {
    const raw = (entry ?? {}) as Record<string, unknown>
    const id = text(raw.id)
    const title = text(raw.title)
    if (!id || !/^(?!__)[\w-]+$/.test(id) || !title) {
      throw new Error(`every entry in ${field} needs a title and an id of letters, digits, "-" and "_" (not starting with "__")`)
    }
    return { id, title, icon: icon(raw.icon), description: text(raw.description) }
  })
}

export function parsePanelManifest(json: string, folder: string): PanelManifest {
  const raw = JSON.parse(json) as Record<string, unknown> | null
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('panel.json must hold an object')
  }
  const entry = text(raw.entry) ?? 'index.html'
  if (/[\\/]/.test(entry)) {
    throw new Error('entry must be a file in the panel folder')
  }
  const location = (text(raw.location) ?? 'panel') as PanelLocation
  if (!LOCATIONS.includes(location)) {
    throw new Error(`location must be one of ${LOCATIONS.join(', ')}`)
  }
  return {
    title: text(raw.title) ?? folder,
    icon: icon(raw.icon) ?? 'window',
    location,
    description: text(raw.description),
    badge: typeof raw.badge === 'number' ? raw.badge : undefined,
    entry,
    actions: items(raw.actions, 'actions'),
    more: items(raw.more, 'more'),
  }
}
