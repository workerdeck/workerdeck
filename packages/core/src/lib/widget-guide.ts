export const WIDGET_GUIDE = `# WorkerDeck widgets

A widget is a small interactive page drawn inside the chat, in the row of your widget_show call. Use one when seeing or touching
something beats reading it: a before/after comparison, a chart, a diagram, a form with choices, a summary to explore. Prose, a table or
a code block is better for everything else. It shows in VS Code; other clients show only the row's title, so say the essential in text too.

There is no build step and nobody is asked first, so nothing that costs money or changes things may happen without a click.

## Three ways to give it content

- files: { "index.tsx": "..." } for a small widget.
- dir: "/abs/folder" for a larger one. Write the folder with your normal tools; widget_show copies it. After an edit call it again with the id.
- panel: { name, scope } plus entry: a piece of an existing custom panel, for example one Kanban card. It reads and writes the panel's
  own live state, so a change in the chat is a change on the board.
assets: { "before.png": "/abs/before.png" } copies files of this machine in beside them. In code: import before from './before.png' gives
its URL. Text up to 2 MB, everything together up to 32 MB. Files must lie in the project or a temp folder.

The answer names the widget ("Widget w-... v1") and any compile error. To change it, call widget_show with that id: it updates where it
stands, keeps its state, and files you leave out stay. Do not show a second copy.

## Code

The same as a custom panel: a script entry (.tsx, .ts, .jsx, .js) draws into #root, or an .html page of your own. TypeScript and JSX
are compiled for you. react, react-dom/client, lucide-react and @workerdeck/ui, react, client and protocol are available by name, any other
package by URL (https://esm.sh/d3@7, with ?external=react for React packages). Tailwind classes work, and follow the user's theme:
bg-surface, border-border, text-fg-1 to text-fg-4, text-accent, text-success, text-warning, text-danger, text-body-sm, text-label.
Never hard-code colours for text or surfaces: the theme may be light or dark. Call panel_guide for the full list of components and functions.

import { useWidgetProps, useWidgetState, reply } from '@workerdeck/widget'

useWidgetProps<T>()                  the props of the call
useWidgetState<T>(initial)           [state, setState], saved; the widget comes back as the user left it
reply(text)                          sends a message to you, as the user, at once: for a choice or a form
Everything of @workerdeck/panel is exported here too: useWorkerDeck, sendMessage, createAgent, openSession, openFile, openUrl, notify,
confirm, clientFor and more.
An .html page has window.workerdeck: { props, state, setState(next), onState(run) }.

## Size and life

- The row grows with the content up to 80% of the view, then the widget scrolls inside once clicked. Give the page its natural height; do not use
  100vh or h-screen. A canvas or map needs a fixed height. The width is the chat's, often 400 to 900 px: use w-full and handle narrow.
- The page has no padding and a transparent background. Leave out a heading: the row shows the title.
- It is removed when scrolled out of view and loaded again when it comes back. Keep what must survive in useWidgetState.

## Example: index.tsx

import { createRoot } from 'react-dom/client'
import { Button } from '@workerdeck/ui'
import { notify, reply, useWidgetProps, useWidgetState } from '@workerdeck/widget'

function Choice() {
  const { options } = useWidgetProps()
  const [picked, setPicked] = useWidgetState(null)
  return (
    <div className="flex flex-wrap gap-2 py-1">
      {options.map((option) => (
        <Button key={option} size="sm" variant={picked === option ? 'default' : 'outline'}
          onClick={() => { setPicked(option); reply('I pick ' + option).catch((error) => notify(error.message)) }}>
          {option}
        </Button>
      ))}
    </div>
  )
}

createRoot(document.getElementById('root')).render(<Choice />)
`
