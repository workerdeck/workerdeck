import type { SessionEvent } from './index.ts'
import { BUILTIN_TOOL_TITLES } from './tool-titles.ts'

export type SessionActivity = { text: string; since: number }

export const ACTIVITY_TEXT_MAX = 80

export const THINKING_ACTIVITY = 'Thinking'

const FILE_VERBS: Record<string, string> = {
  Read: 'Reading',
  Edit: 'Editing',
  MultiEdit: 'Editing',
  Write: 'Writing',
  NotebookEdit: 'Editing',
}

const PLAIN_ACTIVITIES: Record<string, string> = {
  Bash: 'Running a command',
  Grep: 'Searching code',
  Glob: 'Finding files',
  WebFetch: 'Fetching a web page',
  WebSearch: 'Searching the web',
  Task: 'Running a sub-agent',
  Agent: 'Running a sub-agent',
  TodoWrite: 'Updating the checklist',
  ToolSearch: 'Loading tools',
  Skill: 'Loading a skill',
}

const ACTIVE = new Set(['starting', 'running', 'awaiting_approval'])

export function toolActivity(name: string, input: unknown): string {
  const fields = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const verb = FILE_VERBS[name]
  if (verb) {
    const file = basename(fields.file_path ?? fields.notebook_path)
    return clampActivity(file ? `${verb} ${file}` : verb)
  }
  if (name === 'Bash' && typeof fields.description === 'string') {
    return clampActivity(fields.description) || PLAIN_ACTIVITIES.Bash!
  }
  const known = PLAIN_ACTIVITIES[name] ?? BUILTIN_TOOL_TITLES[name]
  if (known) {
    return known
  }
  const mcp = /^mcp__.+?__(.+)$/.exec(name)
  return clampActivity(mcp ? mcp[1]! : name) || 'Using a tool'
}

// Top-level work only: a sub-agent's tool calls would make the row flicker between two threads of work.
export function foldActivity(previous: SessionActivity | undefined, event: SessionEvent): SessionActivity | undefined {
  if (event.type === 'status_changed') {
    if (!ACTIVE.has(event.status)) {
      return undefined
    }
    return previous ?? { text: THINKING_ACTIVITY, since: event.ts }
  }
  if (event.type === 'conversation_reset' || event.type === 'session_closed' || event.type === 'engine_sleep') {
    return undefined
  }
  if (!previous || event.type !== 'assistant_message' || event.parentToolUseId != null || typeof event.message.content === 'string') {
    return previous
  }
  let text: string | undefined
  for (const block of event.message.content) {
    if (block.type === 'tool_use') {
      text = toolActivity(String(block.name), block.input)
    } else if (block.type === 'thinking' || block.type === 'text') {
      text = THINKING_ACTIVITY
    }
  }
  return text === undefined || text === previous.text ? previous : { text, since: previous.since }
}

function basename(path: unknown): string | undefined {
  if (typeof path !== 'string') {
    return undefined
  }
  const trimmed = path.replace(/[\\/]+$/, '')
  return trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1) || undefined
}

function clampActivity(text: string): string {
  const flat = [...text]
    .map((char) => (char < ' ' || char === '\u007f' ? ' ' : char))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
  const points = [...flat]
  return points.length > ACTIVITY_TEXT_MAX ? points.slice(0, ACTIVITY_TEXT_MAX - 1).join('') + '…' : flat
}
