export const PANEL_GUIDE = `# WorkerDeck panels

A panel is a folder that WorkerDeck turns into a real VS Code panel: own tab, name, icon and header buttons, dockable anywhere. There
is no build step. Create it with panel_save, then edit its files with your normal tools; the panel reloads by itself on every change.
The user is asked once to add a new panel. After that its code has full control of WorkerDeck: it may read everything, message agents
and create agents on its own. Build what the user asked for, and let actions that cost money or change things follow a click unless
they want them automatic.

Scope "project" is <checkout>/.workerdeck-panels/<name>/, committed with the repo. Scope "personal" shows in every window.
panel_save returns compile errors. Errors that happen while the panel runs show up in panel_list: check it after the user opened it.

## panel.json (the "manifest" argument)

{ "title": "Kanban", "icon": "project", "location": "panel", "entry": "index.tsx",
  "actions": [{ "id": "add", "title": "Add a Card", "icon": "add" }],
  "more": [{ "id": "clear", "title": "Clear Done Cards", "icon": "clear-all", "description": "optional" }] }

- icon: a codicon name. location: "panel" (bottom, wide and low), "sidebar" or "secondarySidebar" (narrow and tall). The user can move it.
- entry: a script (.tsx, .ts, .jsx, .js) that draws into the empty #root element, or an .html page of your own.
- actions: header buttons. more: rows behind one "More Actions" button. Both arrive in usePanelAction. Optional: description, badge (number).
- Changing title, icon, location or buttons of an existing panel may need a window reload. Everything else is live.

## Files

- TypeScript and JSX are compiled when the panel loads. Types are stripped, not checked. Import your own files relatively
  ('./Card' or './Card.tsx'). import './x.css' applies a stylesheet, a .json gives its value (not panel.json or state.json), any other file gives its URL.
- Available by name: react, react-dom, react-dom/client, lucide-react, @workerdeck/panel, @workerdeck/ui, @workerdeck/react,
  @workerdeck/client, @workerdeck/protocol. Any other package by URL: import * as d3 from 'https://esm.sh/d3@7' (pin the version; add
  ?external=react for React packages). The network is open, but a site must allow cross-origin requests to answer fetch.
- state.json holds the panel's data. The page saves it, and you may write it too: an open panel updates live. Read it before you
  write it, change only what you must, and never replace the user's data with sample data.

## @workerdeck/panel

usePanelState<T>(initial): [state, setState]   state.json, saved on every set; setState also takes a function
usePanelAction((id) => ...)                    header buttons and "more" rows
useWorkerDeck(): { ready, gateways, sessions, projects, selected }   live
  sessions: SessionRow[] = { hostId, hostName, state: 'attention' | 'working' | 'idle' | 'ended', unseen, info: SessionInfo }
    info: id, cwd, model, engine, title, costUsd, contextUsage?: { totalTokens, maxTokens, percentage: 0 to 100 }, agent?: { id, name }. A named agent has info.agent.
  projects: { hostId, entry: { root, archived } }[]     gateways: { id, name, local, probe }[]
sendMessage(row or { hostId, sessionId }, text)   sends at once; resolves when the gateway has it, throws otherwise
createAgent({ name, prompt?, config?: { cwd, profile, model, reasoningEffort, permissionMode } }, hostId?)
  resolves to { hostId, agent, session }; agent.id is also its sessionId. prompt starts the work.
  Pass cwd (a project's entry.root, or another agent's info.cwd); without it the gateway's suggested folder is used, if it has one.
openSession(target, { editor?, beside? })   shows the agent
compose(text)                               puts text into the open agent's message box without sending
openFile(path, line?)  openUrl(url)  notify(text, ...buttons)  confirm(text, button)  runCommand(vscodeCommand, ...args)  setBadge(n)
clientFor(hostId?)                          the full gateway API as a WorkerDeckClient: listProfiles, createAgent, updateAgent,
  retireAgent, updateSession, conversationHistory, attach(sessionId) for live events, readHostFile, writeHostFile, listHostDir,
  worktrees, resolvePermission, answerQuestion, killShell and more
Outside React: getWorkerDeck, onWorkerDeck(run), getPanelState, setPanelState.
clientFor, getWorkerDeck, onWorkerDeck, getPanelState and setPanelState answer at once. Every other function returns a promise that can
reject: catch it and show the message with notify.

## Looks

Use @workerdeck/ui first; it follows the user's VS Code theme.
- Button (variant default, outline, secondary, ghost, destructive, link; size default, sm, lg, icon), Badge (variant neutral, accent,
  success, warning, danger, info), Input, Textarea, Card + CardHeader + CardTitle + CardContent, Spinner, ProgressRing value={0 to 100}
- OptionSelect label value options={[{ value, label }]} onChange
- Menu > MenuTrigger render={<Button />} + MenuContent > MenuItem onClick; ContextMenu the same way; Popover, Tip content="..."
- Dialog open onOpenChange > DialogContent size="sm" > DialogHeader title + DialogBody
- Empty icon title description action onAction
- AgentAvatar row={row} size={24}, SessionStatusIcon row={row}, SessionItem row={row} onSelect (the full agent card)
- SessionPanel client={clientFor(row.hostId)} sessionId={row.info.id} (a complete live chat; give its parent a height)
Tailwind classes work everywhere, including arbitrary values. Theme colours: bg-surface, bg-surface-hover, border-border,
text-fg-1 to text-fg-4 (strong to faint), text-accent, text-success, text-warning, text-danger. Sizes: text-body-sm (normal text),
text-label, text-micro. The body has no padding. Never hard-code colours: the theme may be light or dark. Handle narrow and wide.

An .html entry gets VS Code's plain look instead, and may use <script type="module" src="main.tsx"> with the same imports.

## Example: index.tsx

import { createRoot } from 'react-dom/client'
import { AgentAvatar, Button, Empty } from '@workerdeck/ui'
import { Bot } from 'lucide-react'
import { notify, openSession, sendMessage, useWorkerDeck } from '@workerdeck/panel'

function App() {
  const { ready, sessions } = useWorkerDeck()
  const agents = sessions.filter((row) => row.info.agent)
  if (ready && agents.length === 0) {
    return <Empty icon={<Bot />} title="No agents yet" />
  }
  return (
    <ul className="flex flex-col gap-2 p-3 text-body-sm">
      {agents.map((row) => (
        <li key={row.info.id} className="flex items-center gap-2 rounded-md border border-border bg-surface p-2">
          <AgentAvatar row={row} size={24} />
          <button className="min-w-0 flex-1 truncate text-left" onClick={() => openSession(row)}>{row.info.agent.name}</button>
          <Button size="sm" variant="outline"
            onClick={() => sendMessage(row, 'Give me a two-line status.').catch((error) => notify(error.message))}>
            Ask for status
          </Button>
        </li>
      ))}
    </ul>
  )
}

createRoot(document.getElementById('root')).render(<App />)
`
