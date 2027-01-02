# Clients

The first-party clients beyond the dashboard: the VS Code extension, the reference embedding,
the native app (iOS and Android). Dispatched from `AGENTS.md`.

## `apps/vscode`

the VS Code extension, published to the **Visual Studio Marketplace** as
`silkweave.workerdeck-vscode` by the `vscode` job on a version tag, which also keeps the `.vsix`
as a run artifact; `pnpm install:vscode` side-loads a local build. A workspace member like any package (esbuild for the extension host,
Vite for the webview, both from `@workerdeck/source`), importing `client`/`react`/`ui`/
`protocol` and **never** `core`/`server`. The webview runs an *unmodified* `WorkerDeckClient`
+ `SessionPanel` (root entry - no Monaco; VS Code is the workspace): its `fetchImpl`/
`WebSocketImpl` are postMessage shims, executed on the extension-host side with Node fetch /
`ws` plus the gateway's `Authorization: Bearer` header - keys stay in `SecretStorage`, the
webview CSP has no external `connect-src`, and the bridge refuses URLs not belonging to a
registered gateway.

**Transcripts persist in the extension host, not the webview.** Every session tab is its own webview, so the
react package's in-memory transcript LRU never survives a tab; the panel installs `bridge.transcriptStore`, whose
`wd-transcript-*` messages `src/transcript-files.ts` answers with files under `globalStorageUri/transcripts`
(0600, written via a `.partial` rename, one queue for all webviews, pruned to 16 by mtime). Webview IndexedDB is
not used: its storage follows the webview's origin, which is not something the extension controls. The host keeps
its own copy of the bound (16) so the extension bundle never imports React.

**Your profile picture.** The application setting `workerdeck.personPicture` takes a file path, including `~/`.
The extension host checks the signature and size (PNG, JPEG, WebP or GIF up to 512 KiB) and uploads to each
gateway on connection and when the path or person changes. Clearing or resetting the setting clears the upload.
An unconfigured window leaves pictures alone. The host reports failures as warnings. Session and sidebar
webviews fetch the bytes through the authenticated bridge and display blob URLs.

`activate()` wires the models, views and surfaces; the commands are tables keyed by command id
(`src/commands.ts`: `hostCommands`, `viewCommands`, `sessionCommands`, registered by
`registerCommands`), and the model / permission-mode / skills pickers share `pickFromVitals`
(empty message, then a QuickPick whose `disabled` rows stay visible and unpickable). Every native
multi-step flow (gateways, sessions) uses `quick-input.ts`'s one `showPick`/`showInput`
and its `BACK`/`CANCEL` symbols. The sessions model (polled) and the profiles model (refreshed on demand) both
load through `HostSnapshots` (`src/host-snapshots.ts`): one snapshot per gateway, each drawn as it answers, a pass
that waits at most 4 s on any one gateway, one request in flight per gateway with at most one follow-up queued
behind it, a refresh during a pass queued rather than dropped, and landings from before a host edit discarded.

**`@types/vscode` is pinned with a tilde to the `engines.vscode` floor (`~1.146.0`), and a
dependency sweep must not carrot it up.** The types version *is* the API surface you compile
against, so types newer than the declared floor let a call to an API that does not exist in the
oldest VS Code we claim to support typecheck cleanly and then throw at runtime, on exactly the
users who cannot see the failure in review. `^` is wrong here for a subtle reason: `@types/vscode`
spells the VS Code version in its *minor*, so `^1.106.0` happily resolves to 1.134 and silently
buys the whole newer surface. Raise the two together or not at all.

### The panel: the terminal at the editor's cell

It runs the panel with `focusComposerOnClick` (dead-space
clicks land in the input; controls and drag-selections keep their meaning) and **at the
editor's own cell**: `terminalMetrics` is resolved host-side from `editor.fontSize` /
`editor.lineHeight` (the same three readings VS Code makes of the latter - 0 automatic, <8 a
multiplier, else pixels - rounded, because a fractional cell puts every other row on a
half-pixel), overridable per `workerdeck.terminal.fontSize`/`.lineHeight`, so the panel, the
editor and the integrated terminal draw at one size. Everything the first paint needs is
stamped on `#root` - variant, cell, affordances, `workerdeck.transcript.experience` (`SessionPanel experience`, default on: the speaker lane, approval card and live bar of `docs/PACKAGES.md` § ui; its High Contrast identity colours and the `workbench.reduceMotion` switch live in `webview/styles.css`), `workerdeck.showThinking` (`hideThinking`) - and a change to any of them, or to
the two `editor.*` keys, re-renders the panel through the same `reloadWebview()` the dev
reloader uses. `showThinking` is the exception: it is a reading toggle (the `$(thinking)` status
item, `workerdeck.toggleThinking`), so a change posts `wd-thinking` to every surface instead of
reloading them, and `#root` only seeds the first paint. The webview repoints `--cw-font-mono` at `--vscode-editor-font-family`
unconditionally, which is what makes "the agent panel is in my editor font" true under a theme
that is monospace by construction. `workerdeck.fontFamily` only moves the *sans* token (the panel's
dialogs, menus and popovers; the terminal transcript is always mono), and is stamped on `<html>` by
`webviewHtml` because it must be right on the first paint. The **panel alone** opts in - the
sidebar and section views are workbench UI and follow `--vscode-font-family`, which is the
webview baseline `styles.css` sets.

### Surfaces: the Agent panel and editor tabs

A session's webview is a **surface**, and there are two kinds: the bottom Agent panel (a
`WebviewView`, always exactly one, may be empty) and editor tabs (`WebviewPanel`s of viewType
`workerdeck.session`, zero or more). `src/session-surface.ts` is everything a session needs from
its host - transports, the permission toast, the single open-subagent/reveal slot, the session
push, model/mode/insert - and the two hosts (`panel.ts`, `session-tab.ts`) only differ in how
they materialize, focus and persist. `WebviewHost` is generic over the surface (`webview`,
`visible`, `onDidDispose` is all it needs); `WebviewViewHost` adds `resolveWebviewView` for the
view-based providers. `src/surfaces.ts` is the registry: the list, the focused surface,
`find(hostId, sessionId)`, `reloadAll()`.

Two invariants keep the rest boring. **A session lives in at most one surface.** Cmd (macOS) /
Ctrl (elsewhere) + click on a session card opens it in a tab in the active column, Alt/Option +
click to the side (`ViewColumn.Beside`, the explorer's own open-to-the-side modifier);
`SessionItem.onSelect` now receives `{ meta, ctrl, alt }`, which the dashboard and the
embedding ignore, and `wd-select-session` carries the resolved `target`. If the panel was
showing that session the tab *moves* it: the panel keeps a `held` reference and renders an
info state ("open as an editor tab" + a Focus button, `wd-focus-held`) until the next single
click replaces it. A single click on a session a tab holds reveals the tab instead of the panel,
and closing a tab hands its session back to a panel still holding for it (`show` with `quiet`,
so a closing tab never forces the dock open). Deleting a session disposes its tab. The panel
title action **Open in Editor Area** and the editor title action **Move to Panel** (gated on
`activeWebviewPanelId == workerdeck.session`) are the terminal's "Move Terminal into Editor
Area" pair, and both rows are in the card's `⋯` QuickPick.

**One surface is focused, and it is sticky.** Sources: a tab's `onDidChangeViewState.active`,
a `wd-focus` message every session webview posts on `window` focus / `focusin` (a
`WebviewView` has no `active` notion, and a panel with no session does not claim focus), and
`selectSession`. Clicking into a text editor does not clear it, same as the terminal status
item. Every former singleton re-targets to the focused surface: the status bar, the section
feed's `vitals()`, `model.setSelected` (which is how the sidebar highlights the focused
session; the sub-agent frame included), the model/mode QuickPicks, `useSkill`,
`openProjectFolder`. `workerdeck.hasSession` is "any surface has a session";
`workerdeck.panelHasSession` gates the panel's title action. `markSeen` runs over every
visible surface, and vitals are per surface (`surface.vitals`), so a tab streaming in the
background never moves the focused session's readings. Dev reload and the config-change
`reloadWebview()` iterate the registry.

Tabs are `retainContextWhenHidden` (the notebook trade-off: memory per hidden tab, no
reconnect on switch) and survive a window reload through a `WebviewPanelSerializer`: the
webview persists `{ hostId, sessionId, cwd }` via `bridge.setState` on every
`wd-show-session`, and deserialization rebuilds the tab, converting a panel restored on the
same session into the held state. Title follows the session title on every model change; the
icon is a data-URI circle in the row's `SessionState` colour. An agent's tab is titled by the agent
name instead (a member's reads `Juno · Atlas team`, the same title the panel's held state uses), and
its icon is the agent's face, drawn by `AgentFaceIcons` (`agent-faces.ts`) and written as a light
and a dark SVG under the extension's global storage. Convert local `vscode-userdata` paths
to file URIs for `iconPath`. A missing face uses the agent id fallback. Plain sessions keep the circle (`docs/GOTCHAS.md` §VS Code surfaces). The sidebar's `open` map
(`SidebarState.open`, `host:session` → `'editor'`) draws the "in editor" glyph in the card's
`actions` slot.

### The status bar

The window status bar is the panel's bar, and each of its badges is its own boolean
setting (`workerdeck.statusBar.*`), read per render so a change is just a re-render - usage is
three of them now (`sessionUsage`/`weeklyUsage` on, `modelUsage` off, over protocol's lanes),
and a lane with no window hides. A window without a percentage shows its status. The tooltip
and Usage view show any reset time and explain the scope of a connected Claude setup token.
A running session colours its
status badge via the **foreground** (`charts.blue`), not a background: VS Code accepts only
`statusBarItem.errorBackground`/`warningBackground` and silently ignores anything else, and
both are alarm colours for a session that is merely working. Model
and mode are bar items too, opening **QuickPicks** - a `StatusBarItem` has one command and
no dropdown, so command → QuickPick is the only shape VS Code offers (and the one its own
language-mode item uses); the panel's `onControls` setters are what they drive.

**Parked questions.** The shared panel shows a square amber `? N questions` terminal button above the composer when the card is minimized
or behind an approval. The window status bar provides a second way to reopen it. With `workerdeck.statusBar.questions` enabled (the default), the focused session's
`vitals.openQuestions` shows as `? 2` for two open packs. Hide the item at zero and refresh it on count changes
even when the session status stays the same. Clicking it runs `workerdeck.openQuestions` and sends
`wd-open-questions` to the focused surface to reopen the shared panel's card.

The panel's `onOpenPanel` requests all land somewhere native - none are dropped. The four
section kinds focus their views; **`skills`** opens a QuickPick (also
`workerdeck.useSkill`) over `vitals.composerCommands` - the same merged list the composer's `/`
offers, flattened in `SessionPanel` because the extension host cannot import `@workerdeck/ui` at
runtime. Each row carries a resolved `insertText`, so picking one posts `wd-insert-composer-text`
and no second surface reimplements `skillPrompt` or the leading slash. A disabled skill stays
visible and unpickable, like an ungrantable permission mode; **`files`** runs `workerdeck.openProjectFolder`, the existing
`workerdeck://` mount of the active session's cwd, rather than growing a webview file
browser.

### Attach ownership, paths & the remote filesystem

One live attach per session, owned by the panel: sidebar/status
bar/notifications read REST rollups (`pendingPermissionCount`) or tap frames already flowing
through the bridge - never a second attach. A Cmd/Ctrl-clicked path in the transcript goes
through `usePathLinks` from `@workerdeck/ui` (the webview no longer carries its own copy), whose
matcher `packages/ui/src/lib/path-match.ts` is a named module because the rule earned one: a
match must start at a **token boundary** (unanchored, `@_docs/BACKLOG.md` matched the *suffix*
`/BACKLOG.md` and the host confidently opened at the filesystem root) and a *relative* path must
end in a filename-with-extension, or the modifier underlines `and/or`; a bare filename and a
relative folder count only inside `<code>`. Resolution is host-side (`src/transcript-paths.ts`), in
POSIX arithmetic - the cwd is the *gateway's*, so a Windows host joining
it with `\` builds a path neither side has seen. A click without a line number opens through
the `vscode.open` command, not `openTextDocument`, because the latter throws on binary files
and a `.jpg`/`.pdf` the agent linked would toast "could not open" while sitting on disk; only a
`path:line` click goes through `openTextDocument`, for the selection.

**Finding the path.** Agents write paths that do not exist as written ("open `dist/README.md` in the app/ folder").
`locatePath` (`packages/protocol/src/path-locate.ts`, shared with the dashboard) runs on the click only, never on
hover, and stops at the first step that hits: the path against the session's cwd, then against the project folder;
folder names within `NEARBY_CHARS` (300) before and after the click, nearest first; a file search under the project
folder for paths ending in the clicked one. `~/` and percent encoding are expanded first. Several hits show a quick pick
(the dashboard takes the first), none says so. The markdown link route (`onOpenFile`) hands over an already resolved
path, so an absolute path under the cwd is tried relative to the other folders too. Any other absolute path is taken
literally. The whole lookup has a 6 second budget. Nearby words are checked against one
directory listing per base before anything is stat'ed, so a remote gateway sees a few requests, not one per word.
A local search uses `findFiles` and covers `dist` and `target`; a remote one goes through `/fs/find`, which skips them.

**What a hit opens.** On this machine a folder opens in Finder (a folder with an extension is only revealed, because
opening `Foo.app` would launch it; links are resolved before that check) and an `.html` file without a line opens in the browser. On a remote gateway, or in a
Remote SSH window, a folder becomes the Files view's scope until the next agent click and `.html` opens as text. The dashboard
expands a folder in its file tree and never renders `.html`: agent-written HTML on the gateway's origin could use its credentials.

Remote gateways mount as a `workerdeck://`
FileSystemProvider over `/fs/*` (hash-guarded conditional writes, plus mkdir/delete/rename;
a rename never overwrites, so `overwrite` surfaces as FileExists), which is also what makes
`extensionKind: ["workspace","ui"]` the whole Remote SSH story.

**Files** (`src/files-view.ts` + `webview/files/`, view `workerdeck.files`, first in the WorkerDeck
container) is a webview that redraws the Explorer, not a `TreeDataProvider`: the native tree API has
no inline rename or inline new-file. It roots at a **folder scope** (`src/folder-scope.ts`), not at the
agent's cwd: focusing an agent scopes the view to its project's folder inside the worktree that holds
the agent (protocol's `projectFolderIn`, so a monorepo subproject keeps its subfolder), and expands,
selects and scrolls to the agent's cwd when that lies deeper. A session with no project scopes to its
cwd. Clicking a row in a project's worktree rollout (`wd-worktree-scope`) scopes the view to that
worktree until the next agent click, which always wins, even on the agent already focused; the
scoped worktree's row draws selected (`SidebarState.folderScope`). Go to File searches the same root.
The root is a `file://` URI
when `machine.ts` judges the gateway local (Reveal in Finder, the terminal, git decorations and the
trash then work natively) and as `workerdeck://` otherwise; every operation runs host-side through
`vscode.workspace.fs` / `WorkspaceEdit`, so both schemes share one code path and renames run the
refactoring participants. Fidelity rests on three rules:

- **The DOM and CSS are the workbench's own.** Rows use the Explorer's markup (`monaco-list-row` >
  `monaco-tl-row` > twistie / indent / `monaco-icon-label`) and `webview/files/files.css` is its rules
  with colours as `--vscode-*` variables, which webviews receive. The rules were read from a live
  workbench over CDP: launch a throwaway VS Code with `--remote-debugging-port` and its own
  `--user-data-dir` (unset `ELECTRON_RUN_AS_NODE` first, or the binary runs as Node), then
  `Runtime.evaluate` against the workbench page. Webview frames are not CDP targets in Electron, so
  the webview side is checked by `Page.captureScreenshot` of the sidebar beside the native Explorer.
  Every view shares `main.css`, so the rules are scoped under `.wdf`, and Tailwind's preflight forces
  `border-box` where the tree is `content-box`: `.wdf *` resets it. Modern UI
  (`workbench.experimental.modernUI`) insets rows 4px with a 4px radius; the host sends the flag.
- **Icons come from the active icon theme, generated the way VS Code does.** `src/icon-theme.ts` ports
  the workbench's theme-to-CSS generator (selectors on `name-file-icon` / `ext-file-icon` /
  `lang-file-icon` classes, fonts and SVGs via `asWebviewUri`), and rows carry the same classes
  `getIconClasses` would; the language id per entry comes from the contributed `languages` plus
  `files.associations`. The codicon font is loaded from `vscode.env.appRoot`.
- **Actions are commands with keybindings; only navigation lives in the webview.** Rename, delete,
  open to the side, cut/copy, copy path and reveal are `workerdeck.files.*` commands bound in
  `package.json` under `workerdeck.filesFocus && !workerdeck.filesEditing` (a webview forwards every
  keydown to the workbench, which is what makes this work; `focusedView` is never set while focus is
  inside a webview view, so the webview reports its own focus as `wd-files-focus`), so they show in Keyboard
  Shortcuts and rebind like the Explorer's; New File/Folder ship no default, as in the Explorer. The
  webview keeps arrows/Home/End/Page, Space, Enter-to-open off mac, Cmd/Ctrl+A and Escape, and calls
  `stopPropagation` on each so no global keybinding fires twice; it reports `wd-files-editing` while an
  inline input is open so no shortcut lands inside it. Cmd/Ctrl+V stays in the webview because only the
  browser `paste` event carries OS files, with a short fallback to the in-view clipboard.

**Compact folders** follow `explorer.compactFolders`: `flatten` folds a folder whose only child is a
folder into one row while the listings are known (`EntryRow.chain`, head first). A row is keyed by its
chain head, which stays put as the chain grows; `entry` is the last member, whose children it walks.
Each member is its own `a.label-name` with `data-icon-label-index`, as in the workbench, so a click,
right-click, drag or drop lands on the member under the pointer, and Left/Right/Home/End move between
members before they move in the tree. The active member resets to the last one when the chain changes
length, which is what the Explorer's re-render does. Expanding also opens every lone subfolder below
as its listing arrives (the Explorer's `autoExpandSingleChildren`), and the host's `wd-files-moved`
after a rename or move rewrites expanded uris so the tree under it stays open. `files.exclude` is
matched by `src/glob.ts`, a port of the workbench's glob semantics (`**` spans segments and, last, the
folder itself; braces may hold `/`) plus the `{ "when": "$(basename).ts" }` sibling clause, against
the path relative to the containing workspace folder, or to the view's root outside one.

**Sticky scroll** follows `workbench.tree.enableStickyScroll` and `stickyScrollMaxItemCount`.
`stickyRows` ports the workbench's `StickyScrollController` over the flat rows (`treeShape` gives each
row its parent and last descendant): walk up from the row under the stack, pin the ancestor below the
previous pin, push a pin up once its last descendant scrolls past, and drop pins past the item count or
40% of the view. So one row of scroll can pin a whole nested chain at once, exactly as in the Explorer.
The stack sits in a zero-height `position: sticky` anchor at the top of the scroller, so it never shifts
the rows or covers the scrollbar. A click on a pinned row focuses it and scrolls it to where it is drawn;
its twistie collapses it. The webview frame is a CDP target of its own (`/json/list`, `purpose=webviewView`),
so its DOM and scroll offsets can be driven and read directly in the probe.

Decorations (`src/file-decorations.ts`) are git status from the built-in git extension's API (local
roots only) plus diagnostics, bubbled to folders as colour only. Another extension's
`FileDecorationProvider` cannot be read, and OS file drops need Shift held, as in every sidebar
webview. Remote trees have no watcher: they refresh on the provider's own change events, on becoming
visible, and when the focused session's status changes. Go to File is a QuickPick over `/fs/find`.
A development host started with `WD_FILES_DEV_FOLDER=<dir>` pins the view to that folder with no
gateway, which is how it is exercised in isolation.

**Local-vs-remote is a question about machines, not about URLs** (`src/machine.ts`). A loopback
URL settles it for free, but the common case does not have one: a gateway bound to a LAN or
tailnet name (`--host toby.example.ts.net`) serves the very machine the window runs on, and
judging it remote sent every transcript click through the `workerdeck://` provider - a second
editor for a file the explorer already had open, no Reveal in Finder, no git gutter. So the
gateway answers `GET /meta` with a `machineId`, an opaque hash of hostname/platform/arch/home,
and a client that computes the same string for itself is looking at its own filesystem. Three
properties carry it: the fingerprint is **never derived from probing paths** (two checkouts of
the same repo would lie); it is **operator-gated**, since the only client that acts on it also
means to read that machine's files; and it is **optional**, so a gateway that predates it stays
remote exactly as before. The answer is cached per gateway *against the URL it was measured at*
- re-pointing a gateway keeps its id - warmed on the sessions probe, and read synchronously
(falling back to loopback) by the sidebar view model so no render waits on a round trip.
`apps/vscode/src/machine.ts` recomputes `packages/server/src/lib/machine-id.ts` byte for byte,
because the extension must not import the server; the two change together or local files quietly
stop opening natively.

**Search** (`src/search-view.ts` + `webview/search/`, view `workerdeck.search` in its own
activity-bar container `workerdeck-search`) is the Search view redrawn the same way. VS Code's own
Search is no substitute: it only walks workspace folders, and on a `workerdeck://` mount it finds nothing, because text
search over a file system provider needs a proposed API. It searches through `POST /v1/fs/search` for local and remote
gateways alike; only opening and replacing touch the editor, on the same `file://` / `workerdeck://` URI Files would use.

- **The folder is the Files view's, read from it.** `SearchViewProvider` takes the `FilesViewProvider` as its
  `FolderScopeSource` (`root` + `onDidChangeRoot`) and resolves nothing itself, so the two cannot disagree. A new folder
  drops the old results at once and repeats the search. Folders are compared by URI, never by path: two gateways can hold
  the same path, so every message that runs, opens or replaces names the root URI its results came from. A hidden view
  keeps its last folder until it is shown, so agent clicks do not start searches nobody sees. The view's title names
  the folder (the header reads `Search: team/deck`), with the gateway in front when it is remote: a description would be
  hidden while the view is alone in its container.
- **A gateway that cannot search says why**: `canSearch: false` on `/fs/roots` is a missing ripgrep, an absent
  `canSearch` is a gateway older than the route. It is asked again each time the view is shown.
- **The state is the shared headless model.** `useHostSearch` in `@workerdeck/react` owns the query,
  search on type (`search.searchOnType`, `searchOnTypeDebouncePeriod`), the stream fold and
  dismissals; the webview injects `runOverBridge` as its `run`, which posts `wd-search-run` and
  yields the host's batched `wd-search-events` (40 ms batches) until `end`. Aborting posts
  `wd-search-cancel` and the host aborts the client stream, which closes the request and kills rg.
- **Include and exclude are VS Code's text, expanded by `searchGlobs`** (`src` means `**/src` and
  `**/src/**`, `./x` anchors at the root, absolute paths inside the root are made relative). The
  ignore toggle sends `files.exclude` and `search.exclude` globs whose value is `true` and leaves
  `.gitignore` on; off, it sends neither and rg runs `--no-ignore`.
- **Replace is a `WorkspaceEdit` from the host, never a gateway write**, so undo works and dirty
  editors take the edit. Each match is re-read from the document first and skipped (with a count)
  when its text changed since the search. Files that were clean are saved afterwards, and only a saved file counts as
  replaced: a refused save keeps its rows and is reported. An editor that was already dirty takes the edit unsaved, as in
  VS Code. The replacement text is `replacementFor` from `@workerdeck/protocol` (VS Code's `$n`, `\n`, `\u\U\l\L`
  and preserve-case rules), which the row preview uses too. ripgrep finds the match but JavaScript fills its
  groups, so it answers nothing whenever the two could split the match differently (`\w` beside non-ASCII text, nested
  classes, repeated groups, syntax only ripgrep reads) and the match is left alone, with a count: a skipped match is fine,
  wrong text is not. The text it reads around a match is the line, or the document for a multiline search
  (`isMultilineSearch`, shared with the gateway). With replace open,
  selecting a match opens the Replace Preview diff (a `workerdeck-replace:` content provider keyed by gateway and path).
- **Replace uses the query that found the results** (`HostSearchState.query`), never the fields, which may have been edited
  since. Replace All needs a finished search; a truncated one says so in the count and in the dialog. On a remote gateway
  without `hostFiles.write` every replace is disabled with the reason.
- **Every run gets an end.** A run the host drops (the folder changed, or the run names one it has left) ends with
  `stopped`, which `bridge-run.ts` throws as `HostSearchStopped`; `useHostSearch` repeats it the next time the host names
  the folder (`rootVersion`), and only then, so a hidden view cannot loop.
- **Rows reuse the Explorer's markup and `files.css` rules**, rescoped under `.wds` in
  `webview/search/search.css` with the Search view's own rules after them. Codicon glyphs are
  declared there by codepoint, because `codiconCss` only loads the font. File icons need language
  ids (Seti keys `.ts` on `typescript`), so the theme message carries `languageIndex` and the webview
  resolves names with `src/language-of.ts`, the pure half of `icon-theme.ts`.
- **The command is `workerdeck.search.find`, never `workerdeck.search.focus`**: VS Code generates
  `<viewId>.focus` for every view, and a command of that name that calls it calls itself. Cmd+Shift+F
  and Cmd+Shift+H are bound only while `workbenchState == empty`, so a window with a folder keeps
  VS Code's search; the toggles' Alt+Cmd chords use `workerdeck.searchFocus`, reported by the
  webview like `workerdeck.filesFocus`.

### The navigation rule

**No webview in this extension draws its own header, and no view has
screens.** That is the navigation rule, and it is what the sidebar was rebuilt around: a
pushed screen left the native title still reading SESSIONS over a form, its `+` still
navigating sideways with no history, and a back chevron the extension had drawn itself.
So chrome is VS Code's - `view.title` plus title actions gated on a `setContext` key (a
stateful title button doesn't exist, so an open/closed toggle is *two* commands with
opposite `when` clauses) - and everything that used to be a screen is either its own view
or a native QuickPick.

### Host Mode: the extension as the server's supervisor

**The extension never imports `core`/`server`; it supervises the published `workerdeck` CLI as a
detached child process.** That is the dependency rule, and it earns its keep three more ways
here. The server must **outlive the window** - in-process in the extension host, closing one
window kills the sessions two other windows are watching - so the child is `detached`, `unref`ed,
and writes to `<state-dir>/vscode-host.log` rather than a pipe, because a child writing to the
closed pipe of a dead extension host dies with `EPIPE`. Credentials stay the operator's
environment, resolved by the official SDK/CLI in a child spawned from VS Code's own
(login-shell-resolved) env, which is also the PATH that has `claude` and `codex` on it. And
bundling was measured, not guessed: `@openai/codex` is **275 MB** and the Agent SDK's platform
package **190 MB**, per platform - a `.vsix` cannot carry that.

So the binary is resolved, in order: `workerdeck.host.binaryPath` → `workerdeck` on PATH. There is
no npx fallback: Host Mode needs an installed `workerdeck` (`npm install -g workerdeck`), and its
absence offers to install it in a terminal pinned to the extension's version, which is what keeps
the two on one `PROTOCOL_VERSION`. The ready timeout is 30 seconds.

**The port is the lock; there is no leader election across windows.** Every window probes the
configured port on activation and on any `workerdeck.host.*` change, and adopts whatever already
answers - a sibling window's server and one the operator started by hand in their own terminal
are the same case, which is the point. Only when nothing answers does a window spawn, and a lost
race needs no coordination either: the loser gets `EADDRINUSE` and exits 1 within a second, which
`#awaitReady` reads as "re-probe and adopt", not as a failure. `<state-dir>/vscode-host.json`
is **not** the lock - it is only the ownership record, written after a successful probe and only
by the window whose own child won the port, so that **Stop refuses to kill a server VS Code did
not start**. A lock whose pid is gone is a crash leftover and is cleared on read.

Stopping and restarting confirm against the same reading `workerdeck guard` uses - `starting`,
`running`, `awaiting_approval`, plus any pending permission - in a modal that names the sessions
and says which are blocked on a human. `SIGTERM` is a *drain* in the CLI (turns in flight
finish), so Stop sends one, waits 30s, sends a second (the CLI's own "stop now"), then `SIGKILL`;
the `SIGTERM`s go to the server pid; `SIGKILL` takes the group. Stored sessions survive all of it, which is what makes the prompt tolerable at all.

**A settings change that reaches the argv offers a restart, never performs one.** `needsRestart`
(`host/settings.ts`) lists the keys; port and state dir are left out because `sync` already follows
them to whatever server they now name. Only the focused window asks, and only about a server VS Code
launched (`owned`), since every window sees the same change and a hand-started server never read
these settings. Restart Now goes through the same busy-sessions confirmation as the command.

**`workerdeck.host.binaryPath` runs a checkout through `scripts/workerdeck-dev`**: a single executable is all that
setting can carry, and a source run needs node flags. Never point it at `packages/cli/build/cli.mjs`, which is stale
until the next `pnpm build`. `pnpm dev:isolated` writes exactly that setting (`docs/DEVELOPMENT.md` §Isolated instance).

The managed instance registers itself as a gateway (`workerdeck-managed`, named by
`workerdeck.host.name`, default "This machine"; a rename re-registers it live through `sync`) - the
one exception to **there is no implicit localhost gateway**, and marked `managed` so the Gateways
view offers a gear to Host Mode's settings instead of the edit/remove pair; removing it means
turning Host Mode off. Two security rules are not negotiable. Every `workerdeck.host.*` key is
**`scope: "machine"`**, never `machine-overridable`: a workspace-scoped `bindAddress: "0.0.0.0"`
in a cloned repo's `.vscode/settings.json` would silently expose an agent runner on the LAN. And
the auth key reaches the child through **`WORKERDECK_AUTH_KEY` in its environment, never argv**,
because `ps` is world-readable. A non-loopback bind or `workerdeck.host.remote` forces a key
whatever `requireAuthKey` says; a non-loopback bind announces itself once with a Copy Auth Key
action. **WorkerDeck Host: Copy Auth Key** (also in the status item's menu) copies it again any time.
The Gateways status item's tooltip also carries the keep-awake line per gateway (`wakeSummary`, from
`gatewayRows()`); the sidebar does not draw it, unlike the dashboard's session list.

**One key store: `<state-dir>/auth-key` (0600).** It is the same file a CLI started on that state
dir reads, so a hand-started `workerdeck --remote` and Host Mode agree on one key, and `workerdeck
pair-link` can print it. Turning the key off keeps the file, so turning it back on unpairs nobody.

**Remote access runs the CLI, never a second implementation.** **Enable Remote Access** checks
Tailscale with `workerdeck remote status`, sets `workerdeck.host.remote` and restarts through the
busy-sessions confirmation (a declined restart puts the setting back; `#switchingSettings` keeps the
generic restart offer quiet meanwhile), then runs `workerdeck remote enable`, which verifies the live
process before `tailscale serve` publishes it (`docs/GOTCHAS.md` § Remote mode). **Pair a Device**
runs `pair-link --no-qr` and draws the QR in a script-free webview with `uqr`. **Disable Remote
Access** removes the route first, then leaves remote mode on a confirmed restart. **Add Gateway**
accepts a pasted pairing link and skips the key step. With `workerdeck.host.publicUrl` set (passed as
`--public-url`), Enable and Disable skip every Tailscale step: the operator's proxy publishes the server,
and Pair a Device reads the address from the gateway.

**A service owns the port when its LaunchAgent exists (macOS).** Host Mode treats the gateway on its
port as service-owned while `~/Library/LaunchAgents/dev.workerdeck.gateway.<port>.plist` exists: it
adopts it, never launches or signals a child of its own for that port, and routes Stop, Start and
Restart through `workerdeck service stop|start|restart --force` (the extension's busy-sessions
confirmation replaces the CLI's guard, hence `--force`). The agent's argv is fixed at install, so a
restart whose `gatewayArgv` no longer matches the plist reinstalls (`uninstall`, then `install`) to
apply changed settings. **Keep This Computer Available** confirms, sets `workerdeck.host.keepAwake`
to `always`, stops Host Mode's own child through the same busy confirmation, makes sure
`<state-dir>/auth-key` exists and runs `service install -- <gateway argv>`; the service child gets
no `WORKERDECK_AUTH_KEY`, so the gateway reads that file: remote mode and a public bind always do, and
a loopback `requireAuthKey` passes `--require-auth-key` for it. **Stop Keeping This Computer Available** runs `service uninstall --force`, puts
`keepAwake` back to `work` and lets Host Mode launch its own child again. The `workerdeck.host.service`
context key picks which of the two the palette shows.

Profiles are **not** Host Mode's business, and the extension does not edit them: **WorkerDeck: Open
Profiles in Dashboard** (`src/profiles.ts`) opens `<gateway>/profiles` in the browser (it asks which
gateway when there is more than one), because the dashboard already carries every add, edit, delete,
account-connect and device-login flow and each of them tracks the auth red lines in one place.
`workerdeck.host.configPath` survives as the escape hatch for what JSON cannot spell: a **provider**
profile needs functions, so it is config-file-only by construction.

**Profiles is also a view**, collapsed by default, sitting beside Gateways for the same reason
Gateways is not a screen: a profile is a mode every session belongs to. It is read-only: a list,
the dashboard link in the title and on each row (the bridge carries a list and one verb,
`wd-open-dashboard`). The dot on each row is the gateway's credential probe: green available, red
with the reason inline, grey not yet reported. The gateway name appears on a row only when more
than one gateway has profiles - the same "facet, not frame" rule the Agents view follows.
`ProfilesModel` is **not polled**, unlike `SessionsModel`: a profile changes when someone changes
it, and the one reading that moves on its own is the credential probe on a ~60s server-side TTL,
which the title's refresh action and becoming-visible both cover.

Host Mode runs the server **where the workspace is**, which `extensionKind` alone cannot express:
a local window reports `UI` (having no remote host to be `Workspace` relative to), so the
supervisor is refused only for the one host that really is the wrong machine - a UI-side copy
while a remote is attached (`env.remoteName !== undefined && extensionKind === UI`). The server
log is tailed into a **WorkerDeck Server** Output channel rather than opened as a document, so it
follows live and works for an adopted server as well as one this window started.

The window status badge (`workerdeck.host.statusBar`) is **not** a Host Mode badge, despite the
setting's name and the slot's history: it reads `X/Y` - gateways answering their probe over
gateways that exist - and Host Mode's own counts in both halves *while it serves*, since the
supervisor registers its own gateway on start and unregisters it on stop. A stopped host is
therefore absent from the denominator rather than sitting in it as a permanent miss. A transient
Host Mode state (`starting`, `stopping`, the error `$(warning)`) still outranks the count and
takes the badge whole: those are short-lived, they are what the click acts on, and a count cannot
say "starting". What the count replaced was `:8787` - the steady state used to show the port,
which is the one thing about a running server you can already read off the tooltip, while
"running" would have been true almost always and told you nothing. The badge also outlived its
old hide-when-Host-Mode-is-disabled rule, because a window with only remote gateways still has a
count worth drawing; it now hides only when there are no gateways at all. Clicking it opens the
start/stop/restart/gateways/log QuickPick - a `StatusBarItem` has one command and no dropdown,
and that QuickPick is `workerdeck.host.actions`'s **only** entry point (`"when": false` keeps it
out of the palette), which is why the gateway list the badge counts had to be added to it.

### The Agents, Archived Projects and Gateways views

The Agents view (`workerdeck.sessions`) lists every gateway's sessions at once - gateway
is a facet (filter/sort) beside adapter and state, not the frame; the list is grouped by project. Its rows run `SessionBrowser` with `liveStatus`: an agent's line says what it does now, from `@workerdeck/ui`'s `agentStatus` over `SessionInfo.activity` (the activity and an ellipsis while working, "Waiting for approval" in the warning colour in place of the Approval chip, only the agent's own status label when idle, else nothing), the one source the session panel's live bar reads too. A project heading without a declared name humanizes its folder name (`humanProjectName`). The title bar carries
a **search toggle** (`$(search)`/`$(search-stop)`, `workerdeck.sessionsSearchOpen`; the *host*
owns that boolean, since the key lives where commands do, and closing the bar clears the search
so no hidden text keeps filtering the list) and a **filter button** that opens the shared
`SessionFilters` as a popover the webview draws in its top-right corner (`wd-filters-toggle`;
a press before the view has booted is held until `onReady`). The button is `$(filter-filled)`
whenever a facet is set (`workerdeck.sessionsFiltered`, from protocol's `facetFilterCount`). Worktrees: a card in a linked worktree carries `WorktreeChip`; a project heading whose project lies inside a session's main worktree gets a branch action that rolls `WorktreeRollout` out under the heading (`worktreeSource`, one cached client per gateway; open headings live in `ViewConfig.openWorktrees`); the web dashboard does the same through `clientFor`. **Archived Projects** (`workerdeck.archivedProjects`, collapsed by default) is the same `SidebarProvider` and webview in `mode: 'archived'` (`data-mode` on `#root`): it draws the rows protocol's `splitArchived` puts aside (`SessionInfo.projectArchived`), the archived project count as the view badge, and Deleted Agents (`workerdeck.pastAgents`) in its title bar. Every project heading in both views carries an archive or restore action (`SessionBrowser` `onArchiveGroup`, `PUT /v1/projects/archive`); the Agents instance owns the row commands for both views. The web dashboard wires the same action, and its Sessions menu (the chevron beside New project) opens **Archived projects**: the list swaps to the archived rows and projects until its back line is pressed. **Gateways are their own collapsible view**, not a screen: a
gateway is a mode every session belongs to, so managing them sits beside the list
permanently, with the connected count in the view header's description. There is **no
implicit localhost gateway**.

Adding and editing one is a **native multi-step input** (`src/new-gateway.ts`: URL → name →
auth key, prefilled and backed out of with `QuickInputButtons.Back`), not a form the view
draws over its own list. That is the navigation rule applied to the last place that broke it:
the form was a screen, so the view needed a `+`/back pair of commands gated on a
`gatewayFormOpen` context key, a retained webview so typing survived being hidden, and a
round trip per keystroke's worth of state across the bridge - and the auth key had to be
*sent to the webview* to prefill an edit, because `SecretStorage` is host-side only. The
native flow deletes all four: the key never leaves the host, the bridge carries a list and
two verbs (`wd-edit-gateway`, `wd-remove-gateway`), and the URL is validated by `apiUrl` at
the step that asks for it. The first gateway's URL arrives prefilled with
`http://127.0.0.1:8787` and the name is derived from the URL's hostname, so adding this
machine's gateway is three `enter`s - the same promise session creation makes.

**The mesh lives under each gateway row.** The host reads `GET /v1/mesh/pairs` for every connected gateway
(at most every 5 s while the view is visible; a gateway without the routes simply draws no pairs) and sends it
as `mesh` on `wd-gateways`. Each paired gateway draws indented under its host with its link state and an Unpair
button; a right-click on a host row offers **Pair Gateway...** and **Rename Gateway...** (`wd_mesh` gates both
on the gateway answering the mesh routes), on a pair row **Unpair** (`workerdeck.gateway.*`, hidden from the
palette). Pairing asks for the link in a **password input box** and posts it host-side, so the link, which
holds the other gateway's key, never crosses the bridge or lands in a setting. A row whose mesh name differs
from the local label shows `as <name>`, which is what Rename changes.

**The Agents list reads the mesh on its own.** `SessionsModel` reads `meshPairs` and `meshRows` beside the
session poll (never inside it, and at most every 5 s) and sends them as `SidebarState.mesh`; a pair made,
dropped or renamed in the Gateways view clears that cache. The webview draws `buildListRows` (the remote rows
included) and everything that acts takes `buildRows`. A remote row carries an empty `data-vscode-context`, so
it has no menu. A drop onto a lead elsewhere sends `leadAgentId` (`gatewayId:agentId`) on `wd-team-move`, and
the host plans the move against the mover's gateway alone. **Add to team...** lists the online remote leads
too (`remoteLeadsFor`), each `on <gateway>`. A gateway that answers the mesh read with 401 or 403 (a key that is
no operator) is not asked again until the host store changes or the window reloads.

### Creating a session, the poll & the `+` rule

Creating a session is a native multi-step QuickPick
(`src/new-session.ts`: adapter → folder → model, each step skipped when it
has nothing to ask and backed out of with `QuickInputButtons.Back`), which is what let the
list become a list and nothing else. Every step arrives **pre-answered**, so the flow is
three `enter`s: the folder from this window's open folders, which lead the candidates
*unconditionally* now (the `local` test survives as the hint, not as a filter - a gateway on
a LAN or tailnet address may well be this machine, and offering `~/projects` to someone
sitting in `~/projects/ai/workerdeck` was the bug; a `workerdeck://` mount stays filtered to
its own gateway, being positively another machine's directory rather than merely unverified);
the model and the permission mode from **the session that adapter ran last**, read back off
the gateway's session list rather than remembered at create time, because an operator who
switched either one *mid-session* did it through the in-session pickers and a stored copy of
what they asked for at creation would not know. Mode is a default and never a step - two
questions is one too many for a flow whose point is that `enter` gets you a session - with
`workerdeck.newSession.permissionMode` to pin it ("always start on Auto"; `scope: "machine"`, and
`new-session.ts` reads only the user-level value, because the extension runs in untrusted
workspaces and a cloned repo's `.vscode/settings.json` must never start a session on bypass) and a
clamp against the profile's own capability record, since a mode carried over from another engine would be
refused by the gateway. The **first-prompt step is gone**: interactively you are about to be
looking at a composer, and it was load-bearing for a real bug (a woken session re-ran
`config.prompt`). The poll behind all of it is **ref-counted**
(`SessionsModel.setWatching`) rather than gated on the sidebar alone - two independently
collapsible views render it now, and gating on one leaves the other showing probes frozen
at `pending`; the unread status-bar item holds a watcher of its own, unconditionally while
it is enabled, because it is the one surface that must be live with nothing open. The `+`
in a view title is the *only* way to create: no body ever grows a
second button for it, so an empty state points at the `+` in words and keeps its button
for what the header can't do (clear a filter, widen a scope).

### View layout: the two sidebars

**Search is the only view with an activity-bar container** (above). The others are split across the two sidebars by
default: **Sessions** into **Explorer**, beside the file tree (it is a workspace-level list,
and it is where the `+` lives), and the other seven into a **`secondarySidebar` container
titled "WorkerDeck"** - one tab, stacked vertically, Files → Usage → Context → MCP Servers →
Session Info → Profiles → Gateways, with Usage, Context and MCP Servers collapsed by default. The four detail views (Usage, Context, MCP Servers, Session Info) are `when`-gated on `workerdeck.hasSession`:
they are *about the thing you have open*, which is Outline and Timeline's shape. That gating
reverses the earlier "views must not appear and disappear under the pointer" rule on
purpose; Sessions, Files, Profiles and Gateways stay ungated, which is what keeps both containers' shape
stable. A view that *is* contributed cannot be disabled or collapsed through the API, so a
section with nothing to say says it the only two ways that exist - the header's
`description` (`no session`, `not reported`, `not supported`) and an empty state in the body.
The Context and MCP bodies are `packages/ui`'s `ContextPanel` and `McpPanel` (the dialogs' own
bodies, so the dashboard and the extension cannot drift), Usage is `UsageMeters`, and Session Info
stays drawn here because it reads the polled REST record rather than a transcript.
`viewsContainers.secondarySidebar` is what first set `engines.vscode` to `^1.106.0`
(raised to **`^1.146.0`** on 2026-11-19, since Cursor and Windsurf are not supported targets):
it was proposed-only in 1.104/1.105 and finalized in 1.106, and the schema is
`additionalProperties: false`, so on an older build the key is dropped and the seven views do
not exist at all. That floor is the whole cost of the layout, and it is what would keep the
extension off a Cursor/VSCodium built on an older base. Two things a contributed location
cannot do: it cannot order a view against a *built-in* one (extension views append after
`workbench.explorer.fileView`, so Sessions lands under the tree until someone drags it up),
and it cannot beat a user's stored `views.customizations` - anyone who has already moved
these views needs **View: Reset View Locations** before a new default is visible. Everything
is only a default: any view drags to either sidebar or the panel, and `contextualTitle` is
what names the container it lands in (VS Code otherwise auto-assigns the *source*
container's title, which is how six views dragged out of Explorer all came up "Explorer").

**WorkerDeck: Apply Recommended Layout** (`src/layout.ts`) is the same default for someone with
stored state: it removes Open Editors, Outline, Timeline and Archived Projects (`<view>.removeView`;
`<view>.focus` brings one back), moves Files into the WorkerDeck container (`vscode.moveViews`
always appends, so Files lands last there; only the manifest orders it first), aligns the panel
to the center (a window-wide setting of the user's, which is why only the command does it), and
focuses Files, the Agent panel and Agents. What no command can do, verified in a 1.150 window:
collapse a pane (the manifest `visibility` is a first-run default only), reorder views, hide
the workspace file tree, or set any size. The transcript stays in the bottom panel rather than a
lower editor group: a file can never replace it and the editor grid stays the user's.

### The unread and subagent status items

Unread therefore had to leave the container: a `view.badge` aggregates onto its
**container's** icon, which is now Explorer's, next to a user's files. It is a **window
status-bar item** (`UnreadStatusItem`, `workerdeck.statusBar.unread`), the same count summed
over the sessions the **filter is
showing** - the webview mirrors its view config to the host (`wd-view-config`, one-way;
the shared rules moved to `src/view-config.ts` so both sides filter identically), because a
badge counting rows in hidden sessions sends you looking for something that isn't there. Only
the counts the list draws are summed: a Member's, once its turn stopped; a top-level row draws
none, so it counts none (a phone once showed 1148 unread with no count on screen).
What it counts is **prose** - `SessionInfo.proseCount`, protocol's narrower door - so a
session grinding through forty tool calls shows nothing at all until it says something; the
host reads it through protocol's `unseenCount` rather than the copy of that arithmetic it used
to keep, which is how this badge and the dashboard's came to disagree in the first place.
Two things the move bought: the count no longer needs the Sessions webview to have been
resolved (`refreshUnread` is gated on **neither `#ready` nor `#view`** - gating on `#ready` is
how the count came to sit stale until the sidebar was next opened, reading a session in the
panel moving its watermark with no model change announcing it, and gating on `#view` is what
the old `view.badge` required; `#viewConfig` is restored from globalState for exactly that
case), and sessions awaiting a human can *colour* it amber
rather than only leading its tooltip. `SubagentStatusItem`
(`workerdeck.statusBar.subagents`) sits beside it on the same argument - it is about *every*
session and is most worth showing when nothing is open, since a window with no panel up can be
spending real money on six parallel agents - counted in the same pass over the same filtered
rows, hidden entirely at zero, and coloured on the **foreground** (`charts.blue`) because VS Code
ignores every background but the two alarm ones. Either badge keeps the poll watcher alive:
gating it on `unread` alone left someone who turned unread off watching a frozen count.

### The session card (`SessionItem`)

The list is drawn as **inset rounded cards** (the Figma sidebar design) - and the card itself is
now `packages/ui`'s **`SessionItem`**, and the list around it is `packages/ui`'s **`SessionBrowser`**
(grouping, filtering, the empty states), so `SidebarApp` keeps only what is this host's: the search
bar, the filter popover, the subset line, the gateway empty states, and one `postRow(kind, row,
extra)` turning each card intent into its bridge message. `CardActions.tsx` is the one piece of card
markup left here (the editor-tab glyph and the `⋯`); it used to be ~380 lines of hand-kept markup. The card was born here (the dashboard had no sub-agent
rows, no context ring and no vendor colour until they were lifted out of this webview) and for a
while the two lists were two copies of one design, agreeing on the model and disagreeing on every
measurement. Its prop is the whole **`row: SessionRow`** now, not `info` + `unseen` + `hostName` -
the view model the shared card reads - plus `showProject`/`showGateway`; `SessionBrowser` passes the
row, and `dev-preview` builds one.
The card keeps the two rules this design reversed, deliberately. The **state glyph leads the
title**: the earlier rule optimised for reading one row, this one for scanning twenty, and the
glyph is what tells you which row to read. And **selection is the card's own fill** rather than a
gutter bar, the card being an inset shape with air around it, which leaves the left edge to the
glyph. Line two is the engine's mark and model in the **vendor's own colour**, then the **project**
and gateway muted - the project having replaced the cwd basename in that slot, because the folder
was only ever a proxy for the question the project name answers (`projectLabel` falls back to
exactly that basename, so an undeclared project is byte-identical to what shipped) - and it closes
with the **age**, the one part of that identity run that keeps changing while you read it. Line
one's own tail is the pair that changes while you *look*: the unread badge and the context ring.
**Step rows fold into chips.** Sub-agents, checklist tasks, background jobs (`bash`, a spawned task) and
shells no longer draw a row each by default: line two ends, just before the actions, with one compact chip
per kind present (`StepChips`: the kind's icon only, the count and wording in its tooltip and `aria-label`,
coloured running/failed like the rows). A click expands that kind's rows on that card and highlights the
chip; a folded chip holding the open sub-agent or shell takes the selection tint so the open step stays
findable. Which kinds a card draws expanded is a viewing preference in the view config
(`ViewConfig.expandedSteps`, keyed by `sessionKey`, toggled by protocol's `toggleStepsExpanded`), so it
persists wherever the config does (`globalState` here, `localStorage` on the dashboard). The chips count
what the step filters let through, so `active` shells and sub-agents count only the live ones. A card
rendered without `onToggleSteps` (the dev preview) keeps the state itself. Native apps still draw
the rows.
A project heading's `+` posts `wd-new-agent {hostId, cwd}`, and the host runs the ordinary
new-agent flow with that preset (`createAgent(deps, preset)`): adapters narrowed to that
gateway and the folder step skipped, so a gateway with one profile goes straight to the model pick.
The list is always grouped by project, which **suppresses the project on the row** and
hands the slot back to the basename - `ui`, `server`, `web` under one WorkerDeck heading, which
is the one thing the header cannot say - exactly the rule `hostName` already followed one facet
over, and the answer to "what about the subdirectory". Icon bytes come from the host as a
consequence rather than a preference: the webview CSP has no external `connect-src`, so an
`<img src>` pointed at a gateway cannot load with or without a credential, and the host is
where the gateway key lives anyway (`src/project-icons.ts`, keyed by the wire's
`ProjectIcon.image.hash`, cached forever because a hash names its bytes - editing an icon
arrives as a new key - and failures cached too, the route's 404 being the uniform "no icon"
and a retry one request per session per poll for a picture that is never coming), pushed as
their own `wd-project-icons` message rather than on
`SidebarState`: the state rides a 1.2s poll and an icon is hundreds of kilobytes that changes
when someone edits a repo. That coral survives this webview's `--term-mark` repoint
("a single coral element in an otherwise theme-following surface looks like a stray token")
because it is doing a different job - that rule retired coral from the *panel*, where it meant
"working" and competed with the editor's accent for a meaning the editor owns, while here it
sits against Anthropic's mark and names the vendor. It is carried by the **mark and the model
together** - neither alone identifies a vendor at 13px - which is why the class goes *on* the
`EngineIcon`: it draws `fill="currentColor"` and carries its own `text-fg-3`, so a colour
inherited from a wrapper loses to the svg's own class, and the mark sat muted beside a coral
model from the day the cards shipped. **One token per vendor** (`--vendor-claude`,
`--vendor-openai`, two values each for the two grounds), which reverses the original "gated to
Claude alone". Those tokens and the two maps that read them now live in **`packages/ui`**
(`theme.css`, `vendorMarkClass`/`vendorTextClass` beside `EngineIcon`) rather than in this
webview's stylesheet, since all three clients wear them; they are registered as real Tailwind
colours, not hand-written classes, because `cn`'s tailwind-merge only *replaces* a colour it can
parse and the vendor class has to win against `EngineIcon`'s own `text-fg-3` rather than merely
follow it in source order. The two vendors are **asymmetric, and that is the brands' doing rather than ours**:
coral is Anthropic's accent, while OpenAI's guidelines forbid adding colour to the mark at all, so
theirs is monochrome: **`#fff` on dark, `#373737` on light** - both sanctioned by that guidance,
and the only kind of pair legible on both grounds (the light value is their near-black rather than
`#000`, which also keeps a 12px mark from sitting harder than the `#1f1f1f` title above it) (a green was tried first and is simply wrong, however well it
reads). That full contrast also decides **how far the colour reaches**: Anthropic's covers the mark
*and* the model name, OpenAI's covers the **mark only** (`vendorMarkClass`/`vendorTextClass`), because a
pure-white 11px model name is brighter than the session title above it and inverts the card's
hierarchy to repeat something the mark has already said - which is also the most literal reading
of "don't add any colors". Both lines also share **one 16px icon gutter** (`SessionItem`'s
`Gutter`), because the two glyphs are different sizes: as plain flex children each line's text
started at `icon + gap` and two pixels is invisible as a measurement and obvious as a
misalignment.

### Overflow menu, rename & theme colours

**Agents.** `workerdeck.newProject` (New Project, the `+` in the Agents title) creates a project and no agent
(`createProject` in `new-agent.ts`): gateway (only with several connected), folder, and a name asked only when the
folder resolves to no project ("Use the folder name" or a typed name; no glyph step; a typed folder that does not exist
reports so and returns to the folder step), then `POST /v1/projects`. A folder inside an existing project registers
that project and says so. The heading comes from the snapshot's `projects` (`listSessionsAndProjects`, one poll with
the sessions; `buildProjects` in `view-config.ts`), drawn by `SessionBrowser` through `filterProjects` and
`groupRows`' `projects` option; an empty heading's remove button posts `wd-remove-project` (`DELETE /v1/projects`),
and the Archived Projects badge counts archived empty projects too. That view passes `SessionBrowser` `archived`:
projects sort by name across gateways (`sortGroupsByName`), start folded and never drag. A project heading's `+` posts `wd-new-agent`
with its folder and runs New Agent (`createAgent`: adapter, model, a required name) without the folder step. `apps/native` has the same New project (folder and name, `createProjectCall`) and
still parks the worktree UI.
There is no New Session and no Resume. Team verbs live in the
card's `⋯` QuickPick (`#teamItems` in `sidebar.ts`): Add to team, Leave team,
Dissolve team, Conversations, Delete agent. Faces ride the session list (`AgentRef.face`), so the
webviews draw them with no fetch. **Change avatar** is the one menu entry that does not stay
native: a menu cannot draw faces, so it posts `wd-avatar-picker` and the sidebar webview opens
`packages/ui`'s `AvatarDialog` (the dashboard's editor) over a `WorkerDeckClient` on the bridge
transports; a request before the view has booted waits for its `wd-ready`. Each session surface
also gets `wd-peer-rows` (session id to row, for its own gateway, posted only when the map changes)
for the faces on the composer's `#` rows. **Edit settings** opens the agent's config as a document on a second file system provider,
`workerdeck-agent://<host>/<agent id>/<name>.agent.json` (`agent-settings.ts`): read is
`GET /agents/:id`, save is `PATCH /agents/:id` with the config (a key the edit
removed is sent as `null`, which the gateway clears to its default), so the file in the state dir is
never touched and a remote gateway works the same. `jsonValidation` binds
`media/agent-settings.schema.json` to `*.agent.json` for completion and hovers; unknown keys are
refused on save with the reason. After a save, an idle agent is offered *New
conversation now*, since the config (the record's `requested`) applies at the next conversation. Drag to join posts
`wd-team-move` (session ids; `runTeamMove` refuses a plain session, joins a lead on another gateway through the mover's gateway
as `gatewayId:agentId`, then patches `order` for the mover and its siblings). Drag and Add to team share `#moveIntoTeam`: the `TeamMoveOutcome` (`packages/client`) comes back as
one message. `refreshLocality` reads `/meta` for loopback hosts too (their locality needs no answer, their keep-awake state
does) and forgets it when the read fails.

What is left extension-shaped after the card moved out is exactly **two** things, and they are the
two `SessionItem` takes as props. First, **the overflow is a native menu**: a right-click on a card
opens VS Code's own `webview/context` menu. The card carries `data-vscode-context` (through
`SessionBrowser`'s `rowAttributes`) naming its host, its session and one `wd_<action>` flag per
action `sessionActions` (`src/session-menu.ts`) offers it, so each entry's `when` shows exactly
the actions that card has; every entry runs `workerdeck.session.<action>`, which re-reads the session
from the polled model, so a card that went stale between the poll and the click never runs Stop on a
finished session. Native context menus draw no icons and no disabled-with-reason rows. The last entry,
**More Actions...**, opens the same actions as a **QuickPick**, the one place the recovery items
(Retry start, Send again, Dismiss) appear, because they need a gateway read the menu cannot wait for.
The card draws no menu button and no activity time (`showTime={false}`). The menu
is also where **New conversation** lives, on every live card, named or not, and there is no separate Clear
context: both are the same cut (`clearContextOffered` shows it, `newConversationGate` enables it). It goes
over REST through `startNewConversation` (`@workerdeck/ui/format`), so a refusal over unread input becomes a modal
that states the count, warns when peer messages may be in it, and on confirm calls `discardAndCut`; input that
arrives meanwhile asks again. Second, **rename is a double-click on the title** -
`SessionItem`'s default `renameOn`, and the editor's own feel - where the dashboard, spending its
row hover on three actions instead, drives the same editor from a pencil (`renameOn='external'`).
The colours are not this file's business either: `styles.css` repoints `--row-hover` and
`--row-selected` at `list.hoverBackground` / `list.activeSelectionBackground` and
`--badge`/`--badge-fg` at VS Code's own badge pair, so the shared card wears the user's theme
without a `--vscode-*` variable being named in the component.

**Sleep** sits in the same QuickPick, offered only for a session whose
`capabilities.engineSleep` is true, whose status is `idle`, and which is not already
`engineAsleep`. It calls `POST /v1/sessions/:id/sleep` through `client.sleepSession`, so a 409
refusal (a pending approval, a running sub-agent) arrives as the error toast with the gateway's own
reason, then refreshes the model. The palette's **WorkerDeck: Sleep Session** does the same for the
focused session. A sleeping session stays listed and the next message wakes it, which is what the
status bar's tooltip says for the focused one. Automatic sleep is a Host Mode setting,
`workerdeck.host.engineSleepAfterMinutes` (0, the default, means never): above zero it reaches the
child as `--engine-sleep-after <n>m` and joins the restart-offer keys, and the gateway only puts to
sleep sessions that no client is attached to, so a session open in a view never sleeps on its own.
Agents have their own default, `workerdeck.host.agentSleepAfterMinutes` (15, the gateway's own
default, so it reaches the child as `--agent-sleep-after` only when changed, and `0` as `never`);
an agent's own `sleepAfterMs` still wins, and it is a restart-offer key too.

**Reasoning effort** is a status bar item right of the model (`$(lightbulb) high`, priority 44,
the mode moved to 43), shown when `vitals.efforts` is non-empty and `vitals.effort` is not `null`
(a model that takes none, such as Haiku). It reads `default` while the engine has not reported a
level yet (codex before its first thread). Clicking runs **WorkerDeck: Select Reasoning Effort**, a
QuickPick of `Default` plus the current model's levels, posted to the webview as `wd-set-effort`
and sent as `set_effort`. Badge toggle `workerdeck.statusBar.effort`. Per-model defaults are the
Host Mode setting `workerdeck.host.effortDefaults` (an object, model to level), passed to the child
as repeated `--effort-default <model>=<level>` and one of the restart-offer keys. A gateway the
extension only connects to takes its defaults from its own config.

`workerdeck.host.agentContextReset` (`off`, the default, `on` or `never`) reaches the child as
`--agent-context-reset <value>` when it is not `off`, and is a restart-offer key. An agent-requested
reset is a cut: the tab stays on the same session id and shows conversation n+1, where the
agent's reason shows as a notice opening the new conversation, followed by the agent's prompt.

### Custom panels

A panel an agent builds: a folder with `panel.json`, an entry (script or HTML) and `state.json`, shown as a real VS Code panel. Personal
ones live in `<state dir>/panels/`, a project's in `.workerdeck-panels/` at its checkout (trusted workspaces only). Agents make them with
the `panel_*` tools; `packages/core/src/lib/panel-guide.ts` is the format and the page API, and must be edited with
`webview/panel/panel.ts`: it is all an agent knows.

- **A panel has full control of the gateways** (Tobias, 2026-12-31): no limits on what it calls, loads or sends. The one gate is the
  question before a folder is first added (`#approved`), so nothing of a panel may run before it. Consent is per folder, not per version,
  which is why `panelId` hashes the whole path: two folders sharing an id would share the consent.
- **Companion** (`panel-companion.ts`): VS Code reads views only from a `package.json`, so each panel gets a generated extension without
  code. One per panel: a container added in an update of an installed one does not appear live. A new name, icon, place or button
  needs a window reload, the rest is live. `installExtension` wants a `file:` URI. Orphans go at startup only, so that a branch
  switch keeps where a panel is docked.
- **Build** (`panel-build.ts`): no bundler. Every file becomes a module in a folder of its own per build (windows build the same panel at
  once), and an import map ties the names together. Tailwind runs over the sources for the classes the ui sheet lacks.
- **Runtime** (`vite.panel.config.ts`, `panel-modules.ts`): React, the ui and the client as separate entries of one build, so that a page
  has a single React. Apart from the main webview build, whose chunks would otherwise stop tree-shaking.
- **Page** (`panel-view.ts`, `panel-html.ts`): the saved state is in the HTML, so no code can save over it before it arrived. Calls count
  from 1 in every page; an answer is dropped once the page it was for is gone.
- **Reports**: build and runtime errors go to `<state dir>/panel-reports/`, where `panel_save` and `panel_list` read them. `at` is the start of
  the build, so a save can tell its own report from the one before.
- Files are read from the local disk: a panel saved by an agent on another machine's gateway shows up only there.

### Transcript widgets

A page an agent draws in the row of its `widget_show` call (`packages/core/src/lib/widget-tool.ts`, `widget-guide.ts`). Only VS Code draws it;
every other client shows an ordinary tool row, because nothing of it is in the protocol: the result text names the widget
(`widgetMarkOf`), so changing that wording breaks old transcripts.

- **Full control, no question** (Tobias, 2026-12-31), like a panel but without the consent. A write tool that needs neither card nor
  consent, so it only stores under the state dir, and copies only from the project, temp folders and the file roots.
- **Storage** (`packages/server/src/services/widgets.ts`): `<state dir>/widgets/<hash of the session>/<id>/`, files per version, state across
  versions. Bound to the session, not a conversation: a past conversation still draws and saves. A piece of a panel copies the panel's
  code, but reads and writes the panel's own `state.json`. The extension fetches the files, so remote gateways work.
- **A frame of its own origin** (`widget-server.ts`): `srcdoc` and `blob:` frames inherit the session page's policy, so a server on 127.0.0.1
  under a random path serves them. It also gives the frame its own process: a widget that blocks does not block the transcript.
- **What VS Code gives a webview and not a frame inside one** is passed on by `widgetFrame` in `panel-html.ts`: theme, links, shortcuts. The page
  still believes it is a webview (`acquireVsCodeApi`), so `@workerdeck/panel` runs unchanged. `Bridge` drops messages from frames.
- **The result waits for the drawing**, up to 3 s, to carry errors back. The row therefore cannot wait for the result: while a call runs,
  `WidgetStore` finds its widget in the gateway's list. A window that does not paint draws nothing, so running calls are also built off
  screen (`wd-widget-check`), which reports compile errors, or `built`: compiled but not drawn. That report never ends the wait or
  replaces a real one; it only lets the agent hear that nothing is wrong.
  The match is by title and time, and waits for the result where two could be meant: a wrong one would run another widget's page.
- **A save names its version**, and one older than `stateSince` is dropped: a late save of a version that showed panel A must not land in
  panel B. Saves queue per widget, not per frame, since a frame scrolled away and back must read what the last one wrote.
- **An open widget asks for its state every 2 s**, so a change made in another window, or on the board of a panel piece, shows up. The last
  save wins as a whole; there is no merging. One read at a time, and `edit` lets the page drop a state read before its own last change.
- **The wheel belongs to the chat until the person clicks into a widget** taller than its row, and again once the widget loses focus. The page is
  `overflow: hidden` until then, so the browser hands the wheel on by itself and the bottom lock still notices it; "Click to scroll" shows meanwhile.
- **Builds** (`widget-builds.ts`) are held while a frame uses them; an older version goes when its last frame closes.
- **Height**: the page reports it, up to 80% of the view. The last one is stored and feeds the row estimate (`bodyPx`), so an unloaded
  widget keeps its place. A frame out of view is not laid out by Chromium, hence the timers beside its `ResizeObserver`.
- **Unloading** (`widget-slots.ts`): within a screen of the view, four at most, none after a minute in a hidden window. A frame cannot be moved
  in the DOM without reloading, so unloading is removal and only `useWidgetState` survives.

### Dev harness & CSP

The webview build has **no dev server**: `localResourceRoots` means every asset must be a real
file on disk, so the dev loop is `vite build --watch` plus `src/dev-reload.ts` re-rendering the
views in place. Vite's dep optimizer therefore never runs here, and none of its traps are
inherited. The CSP has no external `connect-src`, and `img-src` admits only loopback beyond the
webview's own sources (`http://127.0.0.1:*`, `http://localhost:*`): an inline transcript image loads
directly only from a **keyless local** gateway, header auth being unable to ride an `<img>`. It used
to allow every `http:`/`https:` source, which let markdown an agent wrote beacon anywhere the moment
it rendered; a remote markdown image now renders as a link instead (see `packages/ui`), and a keyless
gateway on another machine no longer shows sent-attachment thumbnails here. Project icons are
exempt because the host fetches their bytes and hands them over as data URLs. A sent attachment
opened from the transcript is read the same way, through the bridged `fetchImpl`
(`client.readAttachment`, a blob URL via `useAttachmentImages` in `packages/ui`): handing the
viewer the gateway URL showed "Image could not be displayed" on any keyed gateway.
`dev/preview.html` + `pnpm dev:preview` renders the cards in a browser against canned data,
because every state worth checking is otherwise rare or expensive to produce on demand; its
fidelity risk is that it hand-supplies the `--vscode-*` variables, so a token it
forgets looks fine there and wrong in the editor; and `.vscodeignore` allows `dist/` only, so
none of it ships.

xterm, which the shell drill-in needs, **required no CSP change**, and the reason is worth
recording so nobody adds a directive for it. It is an optional peer of `@workerdeck/ui` and a
devDependency here, bundled by this app's own bundler: it code-splits into `dist/webview/chunks/`,
and `cssCodeSplit: false` folds its stylesheet into the single `dist/webview/main.css` that
`style-src ${webview.cspSource}` already covers. The element styles xterm's DOM renderer sets on its
own nodes are covered by the `'unsafe-inline'` that was already in `style-src` for the transcript.

### Sub-agents: always drawn, and the panel frame

A session row **draws its sub-agents** (`SessionInfo.subagents`) - `sessionSteps` and `StepRow`,
which live in **`packages/ui`** (`SessionSteps.tsx`) rather than in this webview, that being
exactly why the dashboard had none of them; a session's sub-agents are a protocol fact and how
which of them a card shows is a protocol rule, so neither is extension-specific.
There is **no per-row disclosure**, and the `1/3` count that doubled as its handle is gone with
it: what a sub-agent is doing is the most answerable thing a card can say, and a control that
started closed on every row, on every client, unpersisted, hid it by default. A card draws only
what is still running, with no setting: `runningSubagents`, `visibleShells` and `displayedTasks`
(running and pending) in protocol. The per-kind All / Active / Hide display that once lived in the
filter popover, the `workerdeck.subagents*` commands and the `ViewConfig.subagents`/`.shells`/`.tasks`
fields are gone; a persisted config that still carries those keys loads and ignores them. The sessions title bar carries three buttons and no more - new, search, filter.
**Refresh is in the overflow**, beside resume: the list is pushed over the socket, so a manual
refresh is the thing you reach for when something has already gone wrong.
Pressing a child selects the session and **hands the panel over to that agent's own work**
(`wd-select-session`'s `subagentToolUseId` → `wd-open-subagent` → `SessionPanel.openSubagent`),
still **without focusing the composer** - and now for a stronger reason than before: while a
sub-agent is framed there *is* no composer. That chain was `revealToolUse` → `wd-reveal-tool-use`
→ `SessionPanel.reveal` and was repurposed wholesale rather than joined by a second one; revealing
the row remains the honest fallback meaning for a surface that cannot frame, and `reveal` itself
survives untouched for other callers. A **task** takes the other road: `wd-select-session`'s `revealToolUseId` → `panel.reveal` →
**`wd-reveal-tool-use`** → `SessionPanel.reveal`, which stays on the conversation and travels to the
row where that work was started and finished. A sibling field and a separate arm, not a flag,
because the two go to different panel APIs - and conflating them is exactly how a task came to be
framed as an agent, selecting no items and drawing an **empty agent view**. Tasks draw under the
card again (the **Tasks** view is gone): a checklist item or a spawned task is a `task` step, and
pressing one that carries a `toolUseId` drives this reveal road. A checklist item left
`in_progress` after the turn ended draws as pending rather than spinning, and a live background
task (a backgrounded Bash, say) offers a stop that posts `wd-stop-task` → `client.stopTask`. `panel.ts` holds them
in a single `#pending` slot - one kind at a time, so asking for either withdraws the other and the
mutual exclusion is structural rather than two queues clearing each other - flushed from
`#pushActive` with one strictly-increasing nonce (per-kind values never repeat, which is what keeps
"asking twice means twice" true webview-side). Neither focuses the composer: both are requests to
*read*.
The panel reports back what it actually has framed - `SessionPanel`'s `onSubagentChange` →
**`wd-subagent-open`** → `SessionsModel.setSelectedSubagent` → `SidebarState.selected
.subagentToolUseId` → the card's `activeStepKey`, which draws the **secondary selection**: the
framed agent's row goes blue and its session's card drops to grey. A *statement*, not the echo of
`wd-open-subagent`, and the two are deliberately separate arms: the panel enters frames the host
never asked for (a `Task` row pressed inside the transcript) and leaves them three ways, so a value
inferred from our own requests would be wrong within one click. `setSelectedSubagent` is a setter of
its own rather than another `setSelected`, because the two facts have different owners and
lifetimes - the selected session is this window's and survives a reload via `ACTIVE_SESSION_KEY`,
the frame belongs to the panel and dies with it, which is also why the restore path deliberately
seeds no `subagentToolUseId`. `wd-ready` clears it: a fresh webview has no frame by construction,
and since the panel reports *changes* and is silent on mount, a panel disposed while framed and
reloaded would otherwise never contradict the value the host still held. The sidebar matches
`selected` on **host and session**, not on session alone - ids come from the engines, so two
gateways can issue the same one, and an id-only test lit the wrong card in exactly the
multi-gateway case this window exists to make legible. The webview clears its request in the
`wd-show-session` handler, because a request left standing across a session switch would frame one
session's `Task`
id against another's items.

### The ruling the navigation rule needed

**This is the one place the no-header/no-screens rule needed a ruling rather than an application.**
That rule was written about the sidebar and section views, where pushed screens broke VS Code's
native titles, `+` placement and back affordances, and the cure was to hand chrome back to the
editor. The agent panel is a different view and still draws no header: the takeover changes no
title, builds no navigation stack, and its strip is a line on the transcript's own grid - the same
category as an expanded `Task` row, taken to the whole scroller, with one boolean way back. The
strict reading ("never swap what a webview shows") has no implementable alternative here, there
being no native transcript for the editor to own, so it cannot be what the rule means.

### Unread watermarks & the workspace-scope facet

The cards carry it per session - an **unread badge** of messages since that session was last on
screen (`src/watermarks.ts`, globalState, written **only while the panel is visible and
showing it**; its `prose`/`activity` are lifetime counts for the session id and only ever grow, so neither a
compaction nor a conversation cut resurrects read rows, while its `itemCount` belongs to the `conversation` it
was taken in: a newer conversation's reading replaces it, an older one's never raises it). Messages, from
`SessionInfo.proseCount`: the badge answers *is there something to read*, so a
session grinding through forty tool calls badges nothing until it speaks. The panel turns the same mark into catch-up. The window's open
folders are a facet too, and the only one **on by default**: `workspaceScope()` turns them
into scope roots, and a session is inside one only when the *gateway* could be - a `file:`
folder scopes loopback gateways alone (a remote gateway's identical-looking path is another
machine's directory), a `workerdeck://<hostId>` mount scopes that gateway alone. Because it
hides by default it says so - and in **one** place: a `SubsetLine` under the filter bar
reading `12 of 30 · <cause>` with a single "Show all", rendered whether or not the bar is
open (`subsetSummary` in `view-config.ts` is the rule). It replaced two competing signals,
a dot on the funnel and a separate scope line, which between them never said how many rows
were missing; with the controls now behind a toggle it is the only thing standing between a
scoped-by-default list and "my sessions are gone". A scoped-empty list still offers "show
all folders" rather than the generic clear-filters dead end.

### Rename & dev reload

A session rename is a gateway edit
(`PATCH /sessions/:id` → `meta.title`), never a local override, so every client sees the
same name; it is reached by double-clicking the title, everything else the card can do being
in the `⋯` QuickPick. `src/dev-reload.ts` is development-mode only: a webview rebuild
re-renders the webviews in place, an extension-host rebuild reloads the window (VS Code
cannot swap extension code in a live host).

**A webview reload replaces the document but not the `WebviewView`**, so neither
`resolveWebviewView` nor `onDidDispose` runs - anything keyed to the *document* has to be torn
down in `WebviewHost.resetForReload()`, which the reloader calls before swapping the HTML.
Transports are the case that bites, and it is worth understanding once: `webview/bridge.ts`
allocates socket ids from a module-scope counter starting at 1, and the host routes purely on
that id. Sockets that outlived a reload therefore answered to ids the fresh document had since
handed to *other* sessions, and one session's transcript rows were delivered into another's -
nothing on the wire carries a session id, so no layer downstream could catch it. Note the
teardown must also *latch* silence (`WebviewTransportHost` drops posts once disposed): a socket
close is asynchronous, so its `close` event lands after `dispose()` returns and would otherwise
be posted into the new document. Per-view listeners still belong in `wire`, which must not be
re-run on reload or they double-register.

- **Conversations.** A session keeps its id across conversations, so a surface never moves: surfaces
  are keyed by address (`SessionRef.conversation`, persisted in `SurfaceState`; absent = the current one).
  A past conversation always opens read-only in its own editor tab (the panel shows current conversations only),
  titled `<name> · conversation n`; `wd-go-to-current` from its banner opens the current one where a click would.
  Conversations is a QuickPick from every card's menu (`client.conversations(id)` through `conversationList`,
  named or not); `workerdeck.pastAgents` lists retired
  agents into the same pick. Delete agent... retires a named session (tombstone, then close); the card menu fetches the session's conversations
  when it opens (`conversationRecovery`), for Retry start (`retryConversationStart`) and Send again / Dismiss
  (`settlePendingPrompt`) on any session.
- **Lead-created agents.** A temporary member's card offers **Keep Agent** (`keepAgent`, gated on `agent.temporary`
  in `sessionActions`), a `PATCH { temporary: false }`. In Past agents a retired agent with a handoff reads "Done"
  and its conversation pick starts with a **Handoff** item that opens `agentHandoffText` as an untitled markdown
  document. The hidden-panel approval toast offers only Open and Deny for an `agent_create` or `agent_update`
  card, so neither is approved without its settings on screen.

## `apps/embedded`

**the reference embedding**, and the thing to read before designing another
one: a wiki SPA whose right-hand rail is a sandboxed agent, with the gateway inside the app's
own server. Everything non-`/v1` (the `/api` wiki, the MCP endpoint, the built SPA) is served
through the gateway's `fallback`, so it is **one port** - a tab cannot header a WS upgrade, so a
cookie is the only credential an attach can carry and a cookie is per-origin. An express app is
a `(req, res)` handler, so the `fallback` can simply *be* one: no proxy hop, no second port, no
WS upgrade to forward. It checks `/trpc` **before** handing off to express, because silkweave's
`trpcNode` handler slices its own endpoint prefix off unconditionally and must only ever see
URLs that belong to it. `authenticate`
turns the app's cookie into `{ scope: { user } }` and that is the *entire* ownership model: the
SPA calls `listSessions()` with no filter, because a check the client performs is a check the
client can skip. The agent runs the provider engine under `sandboxedProviderProfile()` raised
exactly twice (`web_fetch`, the `wiki` MCP server) - no shell, no host FS, `eval_script` in an
in-process QuickJS guest with no network. The wiki's operations are **one silkweave action set**
(`src/wiki/actions.ts`) projected onto two transports: `@silkweave/mcp`'s mountable
`mcpTransport` for the agent, and `@silkweave/trpc`'s `trpcNode()` (5.1.0 - a `node:http`
handler, so it mounts on the gateway's own port rather than binding one) for the SPA, typed end
to end via `InferTrpcRouter` with no codegen. That is the shape an app with many tools needs and
the reason it was worth the dependency: `write_doc` and `PATCH /api/docs/:id` had been one
operation spelled twice. **Identity resolves per adapter onto the same context key** - a
per-session bearer token minted in `createEngineRunner` off `config.scope.user` (revoked in
`onClose`) for MCP, the login cookie in `trpcNode`'s `authenticate` for the browser - so an
action's `run()` cannot tell which caller it serves, and no wiki tool takes a `userId` the model
could choose. Below that, **every `WikiDb` query takes a `userId` and every WHERE clause carries
it** - deliberate duplication of the gateway's session scoping rather than a substitute for it:
the gateway decides who may *drive a session*, the db decides whose *documents* a call can
reach, and an agent that talked its way into the wrong tool arguments must still come up empty.
Two independent checks on two different questions is the whole reason both exist. It is also
where the 404-not-403 rule lives - another user's document is a plain not-found, matching the
gateway's uniform disclosure for an out-of-scope session.
`whoami`/`open_doc` are MCP-only: a shared action set is not an identical one, and the SPA
knows what it is showing. The cookie makes `/trpc` CSRF-able, so `sameOrigin()` checks
`Sec-Fetch-Site` (falling back to `Origin`) and **declines** rather than throws - a forged
request falls through to a plain 401. **No operation depends on a field being absent**: `write_doc` (create when `id`
was missing, overwrite when present) was split into `create_doc`/`update_doc` after a live model
sent `id: " "` twenty times and every create tried to overwrite a document named `" "`.
`z.string().min(1).optional()` is *not* the fix - a space has length 1, and a provider that marks
every property required leaves the model no way to omit anything. Optional strings are trimmed
and blank-checked in `run` (`text()` in `wiki/actions.ts`), as a second layer under the split. **UI state is the app's, not the bridge's**
(`src/app/state.ts`): "which doc am I looking at" and "open that one for me" travel as a
server-held per-*user* record the tab `PUT`s on change plus an SSE stream of intents back down
- `whoami` / `open_doc` are two more MCP tools over the same token. `open_doc` reports
`shown: false` when no tab was listening rather than claiming a navigation. Two gotchas it paid for in blood: the MCP
client opens the SSE stream with `GET` and the stateless transport must answer **405**, not
Express's default 404, or the whole connect fails; and a model told to omit an optional `id`
sends `""` or `" "`, so no tool may infer its operation from an absent field. The MCP connect is
`required: true` and the runner is built by `createProviderRunner` - this app is where both
seams came from, and it was the thing dropping `ctx.id`. **Sessions survive a restart** - the
fourth decision in `gateway.ts` worth reading: `sessions: { store: createFileSessionRecordStore(...) }`
plus `parking: { persistLive: true }`, which is the provider engine's only restart mechanism, plus the half that
is easy to miss - the cookie secret is **persisted** (`auth/secret.ts`, `EMBEDDED_SECRET` else a
0600 file beside the database) rather than per-process, because a scoped session 404s for
anyone else, so signing everyone out on boot would preserve every conversation and make each one
unreachable. Storage is `node:sqlite`, one file,
zero deps. **`.embedded/` is data, not build output, and nothing automated may delete it**:
`pnpm clean` removes `dist` only, and wiping the wiki is the separate, explicit `pnpm reset`.
That is not a tidiness rule - the two were once the same script, and it cost someone their
documents. The session records in `.embedded/sessions` hold each session's whole transcript in
plaintext (the live runtime under `parking.persistLive`, and a provider snapshot in every past
conversation's history entry), so they want the same protection as the database beside them. Each
history entry also freezes the session's `scope`, so a past conversation stays readable by its user
alone even if the record's scope changed later. `EMBEDDED_MODEL` (default `gpt-5.6-luna`) is env, not a constant; there is **one**
provider and one key, deliberately - the openai-compatible branch was removed because every
branch in a reference app is a branch a reader must hold that teaches nothing about embedding.
The one thing still deferred upstream is an express-free
`mcpTransport` mount; express stays here purely as a mounting mechanism for `/mcp` and the
static SPA.
- **Action schemas must be zod v4 schemas.** Silkweave 7 (MCP v2 SDK) refuses a classic zod v3 schema at
  `start()` with `unsupported_schema` naming the action, so `src/wiki/actions.ts` imports `zod/v4`.
  `@silkweave/mcp` brings the `@modelcontextprotocol/*` packages itself: never add the SDK here. Silkweave 7 serves
  MCP 2026-07-28 only (2025-era clients get -32022 unless the adapter sets `legacy: true`); our `@ai-sdk/mcp`
  client negotiates it, and OpenAI accepts its draft 2020-12 `inputSchema` (checked 2026-11-09).
- **Every prefix the app server owns must be listed in `vite.config.ts`'s dev proxy, and a missing
  one does not fail loudly.** Vite answers the SPA's `index.html` with a **200**, so the caller gets
  HTML where it expected JSON and the feature quietly never loads. This happened for real when the
  wiki's data moved onto tRPC at `/trpc` while the proxy still listed only `/v1` and `/api`: the
  document rail read "No documents yet" while the agent was demonstrably writing documents, and
  `wiki__opendoc` opened nothing. `pnpm start` was unaffected (single origin), so the reference
  embedding was broken only in the mode anyone reading it would run.
## `apps/native`

The Native Shell app, the one native client (iOS and Android) since the old SwiftUI and Compose apps were retired.
Rules:

- **Claude and Codex sessions only** (Tobias, 2026-10-17). Provider (AI SDK) sessions are a web and embedding
  concern: their file store and `file_delivered` downloads have no UI here.
- **Swift and Java hold no logic.** They decode the core's byte snapshots (`docs/NATIVE-CORE-SNAPSHOTS.md`; run
  offsets come back in UTF-16 units, what `NSString` and Java strings index by) and draw. A rule a view needs is
  ported to `crates/core` first, never written twice. Tones and bands cross as bytes named by `tone_names()` /
  `band_names()`: key colours on the name, never on the enum order.
- **The transcript is exact, never estimated.** The planner wraps and the renderer draws the lines it returned, so a
  row's height is `lines × line` by definition and an unmounted row's offset (the scrubber's input) is known. A line
  wider than its planned column is clipped silently, so a planner cell and a drawn glyph that disagree on width is a
  bug, not a cosmetic.
- **A thumb has no hover, so a wash is the affordance**: `uiPressable` goes behind a pressable line that wears
  nothing else (no band, not open), deliberately fainter than the open wash and the bands, since most of a
  transcript is pressable. If it reads as noise, mark fewer rows; never lighten it further. A press hits whole
  wrapped lines, so one line never carries two targets.
- **Decoding never loses a session to a newer gateway**: the core's enums fall back to `Unknown`, missing
  capability fields read as unsupported, a session that fails to decode is skipped (never the whole list), a body
  that is not a session list (the dashboard's HTML behind a wrong key) keeps the last reading, and an `attached`
  frame the reader cannot follow is a protocol error rather than a session connecting forever. Codex sends no
  `capabilities` event, so the core fetches `GET /profiles` once on attach and offers the profile's catalog.
- Closing a session parks the core `Session` (`session.rs`), so a reopen resumes from the transcript cache
  (`docs/GOTCHAS.md` § Attach replay).
- Apple cannot decode an SVG from bytes: a project icon the phone shows is a PNG, and the gateway's icon route must
  not gain a rasteriser (the cwd is agent-writable). A wrong SF Symbol name draws nothing, silently.
- nsh is pinned: the CLI and the `nsh-*` crates (`=0.9.0` in `ext/wd-core/Cargo.toml`) move together. A `brew upgrade`
  can move the CLI ahead of the crates; then `nsh check` fails with unresolved `wdffi` imports. Compare `nsh --version`
  with the pin first, and move both in one change.
- `theme.json` is generated from `packages/ui/src/styles/theme.css` and `terminal.css`: edit the web tokens, then run
  `node scripts/theme.mjs` (`--check` fails on drift). shadcn names map onto ours: `primary` is our accent blue,
  `accent` is shadcn's hover wash.
- Swift views live in `ext/wd-core/ios/`; `build.rs` compiles them with `swiftc` into a static archive for the iOS
  target being built (device, simulator, Catalyst), and `src/ios.rs` registers them with `#[native_components(ios)]`.
  They hand Rust a retained `UIView` through `@_cdecl` functions. `nsh check` on macOS never compiles them: use
  `cargo build --target aarch64-apple-ios-sim` in `ext/wd-core`.
- Java views live in `ext/wd-core/android/src/`; on an Android build `build.rs` compiles them with the JDK's `javac`
  (`JAVA_HOME`: Android Studio's `jbr`) against the newest SDK `android.jar` into `android/build/wd-native.jar`
  (gitignored), which `[package.metadata.nsh.android] libraries` names. `src/android.rs` registers them with
  `#[native_components(android)]` and loads each class through the context's class loader. Plain Java, no Kotlin: a
  Kotlin jar would need `kotlin-stdlib.jar` listed too. `cargo check --target aarch64-linux-android` needs the NDK
  toolchain; `nsh run --target android` is the check.
- Screens compose `src/ui/` only (the nsh guides' `ui` layer: styled wrappers over `nsh/base`); a look a screen needs
  becomes a variant there. `DESIGN.md` holds the standards and each screen's motion inventory, written before the
  screen. Icons come from `src/ui/lucide.ts`, generated by `node scripts/lucide.mjs` (`--check` fails on drift) from the
  web's lucide-react. Motion durations live in `src/ui/motion.ts` only: nsh's Tailwind has no duration theme key.
- Props, events and commands cross as JSON: pass ids, never transcript data.
- iOS header buttons are `items` / `leadingItems` (SF Symbols that UIKit draws). A drawn `actions` element becomes a
  custom bar view whose glyph sits off-centre in the glass circle, so `actions` is the non-iOS fallback only. A page
  with `leadingItems` gives the pages it pushes a chevron-only back button: iOS 27 morphs a leading item into a titled
  back button and swells it as the push lands, in plain UIKit too (NativeShell's spike, 2026-12-11).
- `calc()` inside `max()` in a style value is dropped silently by nsh 0.9.0; compute such values in JS (`safeArea()`).
- An open session is `ext/wd-core/src/session.rs`: the core's `Session` driven by one task per session on wd-core's
  own tokio runtime (spawn through its handle, never ambient `tokio::spawn` or nsh's command thread), the WebSocket
  over tokio-tungstenite on that runtime, the core's `Effect::Request` through nsh `fetch` on the engine thread. TSX
  holds a numeric handle and reads `Session.views()`; the transcript component takes the handle as its `session` prop.
- Android session WebSockets trust the bundled `webpki-roots` set. The platform verifier requires Android JNI setup
  that the app does not ship. Apple keeps the platform verifier. Test Android attaches over `wss://` because a plain
  `ws://` emulator gateway skips certificate verification.
- `wd.transcript` (iOS) is the old app's renderer as plain UIKit. Rust pushes byte snapshots into a Swift sink from the
  worker thread; the sink decodes there and applies on main in call order. A layout always goes with the lines after it,
  and every metrics change gets a fresh pair: the view draws only with both. The view calls back into Rust
  (`wd_transcript_metrics`, `_visible`, `_press`) from inside UIKit layout, so Rust never calls the view synchronously.
  Its scroll rule is the web transcript's: pinned to the bottom, appends keep the tail in view; scrolled up, the row
  under the top edge is held by key across a new layout.
- The prompt the agent waits on rides `SessionView.prompt` (`ext/wd-core/src/prompt.rs` reshapes `wdffi::Prompt`;
  a plan arrives as text rows through `prompt_plan_rows()`), refreshed on `Changed.prompt` or `chrome`. Its actions
  are `Session.approve`/`deny`/`answer`/`runProposal`/`dismissQuestion`; the core's selection rules are synchronous
  `Answers.toggle`/`toggleOther`/`text`, so a tap never waits on the engine thread. `src/pages/Prompt.tsx` draws it in
  the transcript's terminal style through `src/ui/Term.tsx` (numbered rows that take taps where the terminal takes
  keys), keyed by request id so a new prompt resets its fields. An approval stays docked: a `Scroll` with the height
  cap on the `Scroll` itself (a cap on a wrapper lets the `Scroll` grow to its content and never scroll).
- Questions open in a terminal-style bottom sheet: a mono header line with a dim "minimize", content-sized height
  (empty detents, capped at large) that follows expanding rows, and a footer of terminal buttons that never scrolls
  away ("Chat about this" or Skip on the left, Back / Next / Submit on the right). A blocking AskUserQuestion opens it
  once per request id; a swipe down or "minimize" keeps the answers and leaves a reopen button (`closeOnSwipe`, off
  by default in nsh), "Chat about this" denies, Submit sends and closes. Parked questions ride
  `SessionView.questions` (the `questions` event replaces the whole open set) and open only from the amber
  `? N question(s)` terminal button above the composer, never while a prompt is blocking. Their footer adds Skip, and Submit
  needs every item answered or skipped. The sheet is keyed by pack id and `updatedAt`, so an edit resets its fields
  and a withdrawal falls through to the next open pack. Answers go over REST (`Session.answerQuestion`), not the
  socket command, because only REST carries the 409 for a stale `updatedAt` or a closed pack; it reads as "The
  question was edited. Review it again before answering." or "The question is no longer open."
- On iOS one amber `? N question(s)` terminal button sits on the live line above the composer (also while idle).
  N is `question_count`, the sum of blocking AskUserQuestion requests and parked packs; the blocking sheet opens first, parked packs
  once unblocked. The line reads "Asking a question" when every pending request is an AskUserQuestion. Question tabs and
  footer buttons keep 44 pt targets around a 21 pt fill. Android draws the same parked button above the composer, counting packs, and a
  separate button for a blocking question. Question layout branches read nsh
  `platform.os` (follows the test platform), not the `os` module (the native host, macOS in headless tests).
- The model, effort and mode ride `SessionView.pickers` (`ext/wd-core/src/pickers.rs`: the core's pickers, modes by
  wire name, plus the chrome's labels), refreshed with the chrome; `Session.setMode`/`setModel`/`setEffort` act.
  `src/pages/Pickers.tsx` is the header's options: a native menu on iOS (`pickerMenu` under `ios.headerRightItems`), an
  icon button and a sheet elsewhere. A session that has not reported its mode shows the picker's selected one.
- The status line reads `SessionView` only (the state stands in the header's title, not here): `queued`, `timing` (tap to replayed log, measured by the worker)
  and `meters` (the context ring, up to three plan windows, else the cost: `wdffi::Session::usage`, recomputed with
  the chrome). The profile's own plan reading (`GET /v1/profiles` -> `set_profiles`) is not fetched yet, so the windows
  are the transcript's.
  `SessionView.usage` and `info` carry the same reading spelled out for the Context, Usage and Session info sheets
  (`src/pages/Meters.tsx`), opened from the header's More menu and the rings. New conversation and Delete agent
  go through `Sessions.act` on the session's card (delete asks first, then pops); leaving the screen marks the card
  read with `SessionView.conversation` and `items`. The meters refresh with the chrome and with every transcript
  change outside a replay, since a turn's cost lands after the status that ends it.
- The composer floats: the transcript fills the page and the dock (prompt card, composer) lies over its bottom.
  `Session.tsx` measures the dock and passes its height as `inset` to `wd.transcript`; the view adds the keyboard's
  overlap itself (`keyboardWillChangeFrame`, converted into its own coordinates) and subtracts whatever UIKit already
  put into the adjusted inset, read back, never assumed: a first cut that did the sum in TSX from `keyboardFrame()` and
  the safe area came out one home indicator short with the keyboard up. A tap on the transcript ends editing; a drag
  takes the keyboard down (`keyboardDismissMode = .interactive`). The top scroll edge effect is off (iOS 26), so rows
  do not fade under the pinned prompt.
- A row long press asks the worker for a menu by binding, token, row and key. Android's `TranscriptMenu` checks the token
  and row key before opening the popup. The four picks use the row's last target. Each chip carries its own earlier
  target. The worker checks the menu epoch on a reaction or background action and reads the current reaction state
  when toggling. The core's `row_menu` addresses the row's head item, never the touched line, and Copy takes the
  row's source (an answer's markdown, a call's command), never its drawn lines. Select Text opens the planned lines in a selectable dialog because the transcript draws on a Canvas.
- Transcript pictures load per box as rows mount: Swift calls `wd_transcript_image(handle, request, …)`, the worker
  resolves the tool-result or host path, nsh `fetch` brings the bytes with the gateway's key, and `wd_transcript_image_done` hands them to a shared `NSCache` on main. The
  sticky prompt's line, for a row outside the held window, is read on its own (`wd_transcript_pin` -> the sink's
  `pinned`).
- The list's view config and read marks live in nsh app storage (`sessions.config`, `sessions.marks`): loaded into
  `SessionList::new` at launch, written on any redraw that changed them; a stored search is dropped at load.
- Reordering by grip (`Grip` in `src/pages/Grip.tsx`; nsh's base `Button` has no `onLongPress`). **The grip is the
  responder**: it claims the touch on start, answers the grant with `true` and refuses to hand over. nsh holds off
  only the scroll views *around* a responder (iOS disables the pans of its ancestors, Android asks its parents not to
  intercept), so a responder on the View around the list leaves the list's own pan alive: it takes the touch after
  about 10pt and the drag ends in `onTouchCancel`. The headless engine holds the list for any blocking responder, so
  only `Grip.test.tsx` (a claiming view around the grip must be refused) pins this; never move the claim outward.
  The list's container View only hears the raw touch events (`onTouchMove`, `onTouchEnd`, `onTouchCancel`), which
  keep coming if the grip's cell is recycled. The drag is one finger's: the grant keeps its touch id and
  `gripTouches` (`Grip.tsx`) follows that id alone, so a second finger neither steers nor ends it; the grip hears
  its own `onResponderEnd`/`Terminate` too, for an end the container never hears (the event went down another
  finger's path), a new grab or the screen going cancels a drag left open, and an event that shows the finger gone
  cancels it uncommitted. **The claim is at touch start, the lift 250 ms later** (`HOLD_MS`; Tobias, 2026-12-15:
  a swipe over a grip moved rows by accident): a finger that travels more than 10pt before then lifts nothing for
  as long as it stays down, and a tap does nothing. That early touch does not scroll the list either: handing it
  to the list would mean claiming after the hold, on a move, which is the outward claim the rule above forbids and
  which no headless run can prove safe on a device. The rest belongs to the row the finger came down on (`row`,
  kept at the grant): a poll that gives the grip's cell another row, removes the row or takes its grip away ends
  the rest, and nothing lifts (`test/GripList.tsx`). A lift measures first, so each gesture has an id and a measure that
  answers after a release is dropped. **The lifted row is the row's own component** drawn once more over the list
  (`LiftedProject`, `LiftedCard`: `Heading` / `Card` with `lifted`), at the finger less the point it was taken by, y
  only; the row in the list stays as an invisible gap. An overlay and not a translated cell, because the cell is
  recycled when the edge creep scrolls it out. **The other rows move by reordering the data**: `items()` in
  `Sessions.tsx` draws a TSX-only preview over `sessions()` (`arranged`, `withGap`), and each change of place is
  preceded by `LayoutAnimation.configureNext` (`animate` in `ProjectDrag.tsx`, off under reduce motion), which nsh
  turns into the kept rows sliding (`nsh-core` `list_motion.rs`). The core's rows and the saved config change at the
  drop only. **Hit-testing never reads rows in motion**: both drags take the lifted row's top edge against the others
  as they rest with its gap closed, so a reading taken with the gap anywhere, mid-slide included, gives the same
  answer; the lifted row passes a neighbour when its top crosses that one's middle. Readings wait out a slide
  (`still`) and are void across a scroll or a cell change (`shifts`).
  **Projects** (`ProjectDrag.tsx`, `ProjectSlots.ts`): a lift folds every project to its heading (`folded`; the
  saved folds are not touched) over 250 ms. The gap's place in the folded list is known before it folds (the height
  of what scrolls above the headings, `aboveHeadings`, plus 56 pt per heading above), so the same turn pads the list
  (`padding`: `pad` items above and below) and scrolls it, and the gap stays under the finger. The folded headings
  sit one height apart under that known start, so the place is arithmetic (`slotNow`; `slotAt` over measured
  headings only when the height above them was never measured) and holds while they slide. `dropOnto` gives what
  `Sessions.moveGroup` takes (the core's `groupOrder`, saved with the view config), called once at the drop with
  the place read then, inside the fold or a slide too, so a quick drag lands where the finger let go and one
  brought back saves nothing; `landed` keeps that order drawn until the core's
  list carries it, and the list is scrolled so the heading stays where its gap showed.
  **Cards** (`CardDrag.tsx`): frames are measured, never assumed. `readFrames` (`CardFrames.ts`) measures every
  mounted cell and gives no reading when the list scrolled, a cell mounted, went or took another card while it
  measured, or when one cell has no frame. `Sessions.cardDragMove(frames, top)` answers the stop
  (`SessionList::drag_move` over `vm::list_drag::stop_at`; `session_target` there is the web's resolver, kept for
  the TS goldens and unused by the native app). `rest_stack` takes the lifted card's frame out and closes its gap;
  each boundary of that stack holds up to two stops: into the team of the card above (a place among its members,
  first under a card that can lead, last under its last member), and, where no team continues below, out of every
  team; the card's bottom line splits them, and when one of the two is the card's own place that one gets a band
  around the line (an eighth of the card above), so a card brought back to where it rests, a team's last member
  included, never reads as the other stop. Under a card with room below it (a heading, the list's end) its team is
  joined only within half its height. A member leaves only in the project it is drawn in; an agent of no team has
  its own place there, and a project's only measured card has it at every boundary outside its project. Leads get a verdict from `vm::list_drag::team_drop_refusal`: a refused one gives a stop
  with the refusal and no gap, never a leave, and a lead on another gateway is always refused, since a move goes
  through the mover's own gateway. A team draws its members that need a person first (`vm::team_view`), so a place
  is moved to the nearest one the list can draw (`showable_before`) and saved where that shows (`stored_place`), in
  any team. With no other member of its own team measured the card stays. A frame of a card the rows no longer hold,
  where the lifted card is, gives no target. The target carries the gap (`gap`, `gapBefore`, `gapGroup`,
  `gapMember`) that `withGap` draws, the card at the stop's depth. `endCardDrag(target, frames, top, commit)` reads
  the stop once more at the drop whatever the last answer drawn was (a refusal the card has since left does not
  stand), and `end_drag` judges a join again against the rows as they are and gives it the
  place its gap showed; a leave or a reorder needs the card still in the team it was lifted from. The dropped card
  stays in its gap (`landing`) until the gateway has answered and the list was read again.
  The drag reads the mesh-aware rows the list draws: a paired gateway's member counts in the team's places and is
  never written to, and each sibling's `order` PATCH goes to its own gateway (`SiblingMove.host_id`). There is no
  batch: the mover's PATCH (`lead` + `order`, or `lead: null`) decides, then one `order` PATCH per renumbered
  sibling, then a poll. The answer is `CardDropOutcome.committed`: a 4xx or 504 is `no`, a transport error or any
  other answer is `unknown` (the move may have gone through), as `runTeamMove` in `packages/client`. Headless tests
  read the alerts through `app.onDialog`; the frame reader has its own harness (`test/CardFrames.tsx`).
- Goals: `SessionView.goal` (the core's `GoalView`) and `goals` (what the engine's goals take, `null` when the session
  cannot change one now). `Session.setGoal`/`pauseGoal`/`clearGoal` call the gateway with `SessionView.conversation`;
  `setGoal` runs the core's `goal_dialog_input`, so its refusal is a sentence for under the field
  (`src/pages/Goal.tsx`). The change itself comes back over the socket.
- MCP servers: `Session.mcpServers`/`mcpAction` read the session first (`SessionExtras`: does it report servers, may
  it act on them), then feed the core's `McpView` one answer per call and hand TSX the whole list; a refused action
  refetches and keeps its refusal. A dormant session answers with the core's sentence, shown as the empty state.
- New project (`src/pages/NewProject.tsx`, the glass button beside the search): `Sessions.folders` walks the gateway's
  roots through the core's `HostBrowser` (folders only), `Sessions.createProject` posts `/projects` and polls. New
  agent (a project heading's `+`, `src/pages/NewAgent.tsx`): `Sessions.agentForm` holds a `wdffi::CreateForm` per open
  form (profiles from `GET /profiles`), `agentFormSet` sets one field and answers the form, `createAgent` posts it.
- Project archive (VS Code's Archived Projects, on a phone): `SessionList.groups` leaves archived projects out
  (`SessionInfo.project_archived`, `ProjectEntry.archived`, split by the core's `split_archived` and
  `split_archived_projects`, as protocol's `splitArchived`), and `archived_groups` draws them the same way, never
  reorderable, sorted by name (`sort_groups_by_name`) and folded until opened; `SessionsView.archived` carries them, so drags and the group order never see them. A project heading's
  long press (`src/pages/HeadingMenu.tsx`, the system context menu) offers Archive project, or Unarchive project under
  Archived: `Sessions.archiveProject` sends `PUT /projects/archive` and polls. The list ends in a folded **Archived**
  section (count and chevron, open for as long as the app runs) with the archived headings and their cards: no grips, no
  `+`, and the section is left out while a heading or card is lifted. Closed, it reads as a folded project does
  (`SessionList.archived_section`: the project count without Earlier, "N need you", and the agents that need a person as
  cards under it), and the hero's count includes archived agents. Archived headings key as `archived:<key>`, so a project
  or Earlier drawn in both parts never shares a fold or a cell. The heading menu acts through `HeadingBinding`: its item is always
  built from the heading as drawn (iOS takes the items before it reports the opening) and carries that project's
  token in its id; each opening binds the host, root and state under its own identity, a dismissal moves the binding
  aside for `LATE_MS` (nsh's late selection), and a choice acts on, and consumes, only the binding its token matches,
  the open menu's first; no match does nothing. Each host's polls are numbered as they start: a read applies nothing
  (sessions, meta, mesh, probe) once a later one was applied, or once its gateway was edited (address or key) or
  removed; each host is read from the saved gateways just before it is asked, and the published probes are each
  host's newest. The
  refresh after an archive keeps the host's cards if it fails. Headless tests open the menu on a desktop platform
  other than macOS (`rightClick`): a headless phone never opens the system menu, and a macOS run keeps gateways in the
  real Keychain (`secrets.rs` `durable`).
- Pairing by QR code: `wd.scanner` is the back camera reading QR codes, emitting `scan` (`{ text }`, each code once in
  a row) and `fail` (`{ reason: 'denied' | 'unavailable' }`). iOS uses AVFoundation's metadata output
  (`ios/ScannerView.swift`, `NSCameraUsageDescription` in `nsh.json`). Android has no QR decoder in the framework and the
  jar takes no Gradle deps, so `ScannerView.java` streams Camera2's luma plane into Rust (`RegisterNatives` on the
  class), which decodes it with `rqrr` (`src/qr.rs`); the component asks for `CAMERA` (`nsh.json` `android.permissions`)
  through `nsh::permissions` before `start()`. `src/pages/Scan.tsx`, opened from the gateway editor, reads the link with
  `Gateways.parsePairing`, saves the gateway and pops past the editor. `Gateways.save` with no id updates the saved
  gateway at the same normalized address (new key, its name kept unless one is given), so a code scanned or pasted
  twice never adds a second one. The QR itself comes from `workerdeck pair-link`
  or the VS Code remote access page; both encode the plain pairing link.
- A physical iPhone has no hot-reload host in nsh 0.9.0 (`nsh run --target ios` is the simulator): build a signed
  `.ipa` with `nsh package --target ios --sign "Apple Development: …" --profile <team wildcard .mobileprovision>`
  (about 4 to 7 min, the release runner) and install it with `xcrun devicectl device install app`.
