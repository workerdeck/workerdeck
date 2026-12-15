# Clients

The first-party clients beyond the dashboard: the VS Code extension, the reference embedding,
the iOS app. Dispatched from `AGENTS.md`.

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
and a dark SVG under the extension's global storage, because `iconPath` takes files; without a
face it keeps the circle (`docs/GOTCHAS.md` §VS Code surfaces). The sidebar's `open` map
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
end in a filename-with-extension, or the modifier underlines `and/or`; a bare filename counts
only inside `<code>`. Resolution against the session
cwd is host-side, in POSIX arithmetic - the cwd is the *gateway's*, so a Windows host joining
it with `\` builds a path neither side has seen. A click without a line number opens through
the `vscode.open` command, not `openTextDocument`, because the latter throws on binary files
and a `.jpg`/`.pdf` the agent linked would toast "could not open" while sitting on disk; only a
`path:line` click goes through `openTextDocument`, for the selection. Remote gateways mount as a `workerdeck://`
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

**There is no activity-bar container.** The views are split across the two sidebars by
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
and the Archived Projects badge counts archived empty projects too. A project heading's `+` posts `wd-new-agent`
with its folder and runs New Agent (`createAgent`: adapter, model, a required name) without the folder step. iOS and Android have the same New project (folder and name, `createProjectCall`); the
native apps still park the worktree UI.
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
## `apps/ios`

**Rust-only since 2026-10-16 (Tobias's call).** Every session opens on
`CoreSessionView` over the Rust core (`WorkerDeckSession`, linked unconditionally); there is no
toggle and no Swift fallback. A reopen resumes from the core's transcript cache (`cacheKey` = base URL and session
id, `park()` in `CoreSessionDriver.close()`, kept across launches in Caches via `TranscriptStore.start()`;
docs/GOTCHAS.md § Attach replay). Tapping the status line's `core N s`
shows where the open went: socket, first and last frame, bytes and frames, core and ui seconds. The Swift session screen (`SessionView`, `TranscriptViewModel`, the cards renderer,
the composer, the status bar, the sheets and the host file browser) is deleted, so paragraphs
below that describe them (and the Swift files they name) are history until this section is rewritten. Deep links still land:
a push's `seq` (epoch-checked), a task step's tool call, a sub-agent step's takeover and a shell
step's screen are held as a `CoreEntry` until the replay settles. What the core screen lacks is
listed in `_docs/plans/IOS-ONTO-CORE.md` (newest entry). Slice 7 deleted the Swift reducer,
planner and VT emulator from `WorkerDeckKit`; their goldens are Rust's (`crates/core/tests/conformance.rs`).

native iOS remote control (SwiftUI + XcodeGen; invisible to pnpm/turbo - no
package.json). `WorkerDeckKit/` is a hand-written Swift mirror of `packages/protocol` plus a
REST client - protocol changes must be mirrored there (`WorkerProtocol.version` tracks
`PROTOCOL_VERSION`), transcript changes in the Rust core; see `apps/ios/README.md`.
`context_compacted` draws as an ordinary transcript item, not as a synthetic seam like the recap
row: it has a uuid, so it is addressable and bookmarkable, and it nests inside a sub-agent's
frame on `parentToolUseId`. It appends where `conversation_reset` empties, and leaves
`contextUsage` alone - the engine reports post-compaction occupancy itself. It arrives twice
under one id - `pending` while the engine summarises, settled when the boundary lands - so the
row says it is working and then says what it did (`docs/GOTCHAS.md`).
The agent-view preferences are mirrored too (`AppSettings.swift`): variant as an environment
value the rows read, and the font as one `fontDesign` on the session view - with the composer's
`UITextView` told separately, since UIKit sits outside SwiftUI's font environment. `lines` is
**gone**, replaced by a native **terminal** renderer (`App/Sources/Session/Terminal/` over rows
the Rust core plans). Density is
gone everywhere - every client dropped it - and font stays Cards-only here, as it does on the
web clients. The port carries
the rules across - the two folds, the row-covers-a-*membership* addressing, the cell/wrap model,
the strings that *are* the heights - and inverts one thing deliberately: **the planner wraps and
the renderer draws the lines it returned**, so a row's height is `lines.count × line` by
definition rather than a prediction that can be 99% right. Nothing is estimated, so a
`UICollectionView` with a custom layout takes every frame straight from the height book, and the
pixel offset of an unmounted row - what a scrubber needs - is simply available. Two divergences
from the web client are deliberate and tested as such: a **run of one draws the call**, not
`Ran 1 tool · 1 read` (the fold's justification is row-count compression, and at one call there
is none to be had while the name, input and result preview are all thrown away); and the
result-preview character budget is **derived from the column count**, since 400 characters is
"about four lines" at a hundred columns and thirteen lines at thirty. `TerminalAudit` is the
gate that keeps the exactness claim honest, reported on screen by the `terminal`/`terminalStress`
preview variants - a line wider than its planned column is clipped silently, which is worse than
a wrong height.
**Shell mode** is the one place the phone's composer diverges from the desktop's, and only where
it must: `$` typed as the first character of an empty draft flips it, **refused in
`shouldChangeTextIn` before it is inserted** (`RichTextEditor.onLeadingTrigger`) rather than
cleared afterwards - `textViewDidChangeSelection` fires *before* `textViewDidChange`, so a parent
that emptied the draft from `onEdit` had the character written straight back by
`parent.text = view.text`, and on a shell prompt that meant `$ ls` reaching the PTY. Suppressing
at the insertion is also what the web's `launchTrigger` does, one layer up; the frame and the gutter glyph
go magenta, and the way *out* is tapping that `$` rather than Escape - a phone has no Escape key,
so the glyph that names the mode is also what undoes it. The rule itself is shared
(`TerminalShell.composerTrigger` in the kit, the mirror of the web composer's): `!ls` is ordinary
text that says `!ls`, the deliberate exit puts the swallowed `$` back in the field
(`TerminalShell.exitDraft`), and backspace on an empty prompt leaves the mode with the field still
empty. The `$` outranks `\u{2715}` in the gutter
even mid-turn, because the mode is the louder fact and stop is one tap away again the moment you
leave. The offer is per attach (`AttachedFrame.shell` → `TranscriptViewModel.canRunShell`) and the
mode is dropped if a reattach withdraws it, so a composer can never sit in a state whose commands
the gateway would refuse.

**Every `$` is a tracked shell**, and the phone mirrors stage 1 of that whole: `ShellInfo` (with
`ShellEndReason` decoding **leniently** to `.unknown`, the one union in the mirror that does -
widening it later would cost a `PROTOCOL_VERSION` bump), `user_message.shell`, the `shell`
transcript item, `promotedShells` for the list, and the four `/sessions/:id/shells` routes on
`WorkerClient`. The row is `TerminalShell` + `TerminalPlanner.planShell`: the command, what the
record says, the first `SHELL_INLINE_LINES` lines (bounded in chars too, and clipped on a line past
`SHELL_INLINE_LINE_CHARS`), an expand that fetches the artifact's text view
client-side (never a byte of model context) and a `\u{2715} kill` line. It **upserts by uuid** -
the gateway re-emits the same row as the shell ticks, and what the reader expanded is carried
across those re-emits. A `running` row replayed out of the event log checks itself once against
`GET shells/:id`, because the log can be older than the process; a 404 is an answer, and the row
says the output expired rather than offering to kill something nobody can reach. A running row's
**header opens the drill-in and its last line kills**; every line between them toggles. Two intents
never share one line here, because this renderer presses whole wrapped lines and a second target
inside one would be a coin toss under a thumb - the web can put both on one row because a pointer
can hit either.

**The drill-in is a native terminal**, and it has to be: `apps/ios/project.yml` takes zero
third-party packages, so SwiftTerm was never on the table. The emulator is the Rust core's
(`crates/core` `vt.rs`; the Swift `VTScreen` it was ported from is deleted) - a resumable parser,
a cell grid, scrollback, the alternate screen, 256 colours and true colour. It matters that the parser is
**resumable across `feed` calls**: one CSI arrives split over three frames often enough, and a
parser that reset between chunks would print escape codes at the reader.

Around it, `ShellTerminalModel` owns the emulator and the two directions of the PTY; `ShellGridView`
draws the grid in UIKit (`draw(_:)` over the dirty rect, so a thousand lines of scrollback cost
nothing until they are looked at) and follows the tail unless the reader has scrolled off it;
`ShellKeyboard` is a `UIKeyInput` first responder rather than a text view, because a terminal's
stdin is a stream the process echoes, not a document to edit - and every autocorrect, smart quote
and capitalisation is off for the same reason. The control strip carries what a software keyboard
has not got and a command line needs: Escape, Tab, a **latched** Control (a phone cannot hold one
key while striking another), `^C`, and the arrows.

Three rules the phone shares with every other client. PTY bytes ride `shell_output` frames
**straight to the emulator** and never reach the reducer, the event log, the transcript cache or a
parking snapshot. Redraws are coalesced to 30Hz, so a `yes` costs thirty layouts a second rather
than thousands. And an attach is **per socket**: a reconnect silently leaves the screen watching
nothing, so the model re-attaches on `connectionChange(true)` at whatever size the pane is now.
Leaving the screen detaches and **never kills** - a shell outlives the view that watched it, which
is the whole point of the record.

Colours are the one place the drill-in parts company with the theme. `ShellPalette` resolves
xterm's default sixteen, not `TerminalPalette`: the theme's green means "this changed the
workspace" and that is WorkerDeck's claim about a row, where `ls` asking for blue is the program's.
The web pane overrides only foreground, background and cursor and inherits the rest from xterm, so
matching xterm is what makes one shell read the same on a phone and in a browser.

**A phone has no hover, so a wash *is* the affordance**: `TerminalPalette.uiPressable`, drawn by
`BackdropView` behind any line that carries a press **and wears nothing else** - no band, not
`inOpen`. That carve-out is the design, not an optimisation: a tool call's preview rows are
pressable too, but they already sit in the output band, and a second wash on top would read as
"two targets" when the block is one. So what gets marked is the summary line - the folded run, the
task, the tool header. Strength is **0.028/0.024, deliberately below** the open wash (0.05/0.04)
and the bands (0.04/0.05), because a transcript is mostly pressable and at band strength every
second row would be washed and the rows carrying real meaning would stop standing out. If it ever
reads as noise the next move is to mark **fewer rows, not to lighten it further** - the honest
alternative is marking only blocks that fold something and leaving a plain tool call bare.

**The composer's glyphs are the same ruling, one step further.** `+`, `\u{2715}`, `!` and `\u{21B5}` are ASCII
characters on the web and in the webview, bare until a pointer hovers them; on a thumb they read
as *text that happens to be tappable*, which was the complaint. So on iOS a glyph stands in a
**cell** - a 32pt rounded square, `TerminalPalette.uiCellFill` behind a `uiCellStroke` hairline,
drawn by `TermGlyphButtonStyle` - and the cell washes with `uiPressedCell` while a finger is down.
That wash is **0.10/0.08, deliberately above** `uiPressable`: a 32pt square shows a fraction of a
full-width row's area, and it is momentary rather than ambient.

**The cell is drawn only while the button can act, and that is the whole state model.** A send
with nothing to send has no cell at all - just the dim `\u{21B5}` - which is why nothing here uses a
disabled opacity: a greyed-out button still looks like a button, and an absent one cannot be
misread. The resting `\u{276F}` is bare for the same reason, and it is a plain `Text` rather than a
disabled button, because it is the gutter and not a control. Send is deliberately **not** tinted;
the cell appearing *is* what armed means. Only the two tones that carry meaning survive on top of
the cell - yellow for a running turn's stop, magenta for shell mode.

**Every number in that row comes from Figma, through one conversion.** The frames are
`Prompt/Default`, `Prompt/Focus` and `Prompt/Dirty` on the `iOS` page of the WorkerDeck file
(nodes `43:1965`, `43:1988`, `43:1997`), and the trap in them is that **their units are not
points**: they are drawn over a 1170x2532 screenshot - an @3x capture of a 390pt phone - placed at
585 units wide, so one design unit is two device pixels, or **two thirds of a point**. Reading the
frames' numbers as points makes every one of them half again too large, which is exactly what the
first attempt shipped. `TermComposerMetrics` applies the 2/3 once and keeps the raw frame numbers
legible beside it: a 48-unit cell is 32pt, a 12-unit gap is 8pt, 8 units of side and top padding
are 5.33 against 8 at the bottom, and the 2-unit rule is 1.33pt.

Two structural consequences of matching it. The rule is a **row of its own**, not an overlay: the
frames give it an *outside* stroke, so an overlay ate the top padding and sat every cell 1.33pt
high. And the terminal variant's `DraftStyle.containerInset` is now **zero on both axes** - the
field is one cell of a row that supplies every gap itself, so a horizontal inset pushed the typed
line off the design's column and a vertical one made the row taller than the cell it is measured
against, growing the whole bar. The card shape keeps its 12, because there the field *is* the
surface. The one thing deliberately *not* taken from the frames is the type size: they draw 18
units (12pt), the app draws Dynamic Type's `lineTextUIStyle`, and a hardcoded size would be right
at one content-size category and wrong at every other.

Also gone: the old promise that the gutter glyph sits on the column every transcript marker sits
in. A 32pt cell centres its glyph at 21pt, and the frames accept that.
`packages/ui/src/styles/terminal.css` is untouched either way - the web and the webview keep the
bare glyph and their hover, and the grid audit's "one cell wide, one line tall" rule still governs
there. `UIPREVIEW=composer` stacks all five glyph states.

The same absent hover is why a **long-press opens a context menu** on a row (the collection view's
own `contextMenuConfigurationForItemsAt`, not a per-cell interaction, so UIKit installs one
recognizer per surface and coordinates it with the scroll instead of leaving a hand-added one to
win that fight alone). It carries what the web puts in its hover overlay: the bookmark toggle and
**Copy**, which had no home here at all. Two rules keep it honest. It addresses **the row's own
head item**, never the touched line - `TermLine` deliberately erases where a line came from, and
its `press` is a verb rather than an address (nil on exactly the prose rows most worth marking),
so per-line attribution would be a second answer to "what did this row draw", which is the drift
this renderer exists to refuse; a folded run therefore bookmarks the call its row is named for.
And Copy takes the row's **source** - an answer's raw markdown, a call's command - never its drawn
lines, since the body is already one selectable run and copying what is *visible* needs no menu.
A standing text selection refuses the menu, the same deference `handleTap` pays it. The
selection-long-press against the menu-long-press is the one interplay that still wants a device
check: idb's synthetic input drives neither recognizer - under it the ordinary tap does not
register either - but **XCUITest's input does reach this app** (`WorkerDeckAppUITests`, driven
through testmanagerd, is what proves the session row's tap contract), so that is the tool for the
next such check before a phone.
Hit targets are the standing tension: a one-line block is `metrics.line` tall, ~19pt at the
phone's 12pt cell against Apple's 44pt, and the grid forbids the obvious fix (a row is a whole
number of lines, and a taller row is a different transcript). What is there is free - `handleTap`
**clamps** the line index instead of bounds-checking it, so the blank line `gapAbove` puts above a
block, dead space belonging to nobody, becomes part of the row it separates and roughly doubles
the target for exactly the rows hardest to hit. It is a partial answer by construction: two
adjacent blocks with no gap between them get nothing. None of this is portable to `packages/ui`
and should not be - a pointer is exact and a thumb is not, and `press.tsx`'s rules (refuse a press
that travelled, refuse one with a selection standing) are the pointer's version of the same care.
A **deep link lands on the row that triggered it** rather than at the tail: `TranscriptSeqIndex`
(see `docs/GOTCHAS.md`) maps the push payload's `seq` to the first item appended at or after it,
and `resolveFocus()` is asked from the moment the replay hold lifts, settling **once**. The hold
can lift on a stall, so a row can be found while the transcript is still filling; the kit's
`deepLinkPlacement` then lands on it but marks it incomplete, and
`TranscriptScrollGeometry.pinsAfterJump` refuses to re-arm the bottom pin from where such a jump
lands - the bottom of a filling transcript is not the bottom, and a pin taken there dragged the
reader to the tail with the rest of the replay (`docs/GOTCHAS.md`). A seq is only worth acting on
in the log it was numbered in, so the payload carries `SessionInfo.epoch` beside it and
`deepLinkSeqSurvives` drops the landing to the tail when the session has woken since - absent on
either side means "same log" (`docs/GOTCHAS.md`). Two limits are permanent
rather than debt. The **cards renderer ignores `seq`** - `TranscriptListView` has no row
model to land on, so a deep link there opens at the tail as it always has; deliberate, the
terminal theme being the default. And a **`seq` older than retention** lands on the top of what
remains, which is the closest the transcript can get, untested against a real retention cut.
The **row itself** mirrors the dashboard's (`packages/ui`'s `SessionBrowser`) rather than
inventing a phone shape: two lines, not three - a state *glyph*, title, unread badge and the
context ring on top; the engine's mark, one truncating run of model · project · gateway ·
profile · cost, then the age underneath, in that order. The project slot
is `projectLabel` from the kit, so a declared `shortcode` shortens the phone's row exactly as it
shortens the dashboard's, with no App-side change: **State leads both
lines**, in a 14pt cell the engine
mark lands in underneath - it used to trail, and a trailing glyph has no fixed x, so a list of
thirty gave the eye nothing to run down. The mark itself needed two new pieces the app had
neither of: `engineMark` ported into the kit (`EngineMark.swift`, tested at its edges, because a
row that drew OpenAI's mark beside a name the sidebar spells as Gemini's is worse than drawing no
mark), and **real vector assets**, since SwiftUI has no path-data parser - generated into the
catalog from the very table the web draws inline by `apps/ios/scripts/gen-engine-marks.mjs`, as
template images so `VendorPalette` (the `--vendor-*` hex pairs, ported the way `TerminalPalette`
ports `terminal.css`) tints them. An unrecognised engine draws **nothing at all** rather than the
web's placeholder dot: a dot earns its keep in a sidebar where two text columns share a gutter,
and is a smudge in front of a phone row.
`SessionItem.tsx` is the reference and this row owes it parity - it is a hand-mirror of the one
drawing the product otherwise has (see `docs/PACKAGES.md` §`packages/ui`), so every rule it does
not carry is drift. `UIPREVIEW=sessions` (`SessionsPreview`) is the phone's copy of the
`Sessions/SessionItem` `TheList` story, same sessions in the same order, so the two can be put
side by side; `SessionCard` exists so that preview can draw the composition the list ships
rather than the row alone - and its `onOpen` is **required** for that reason. The first version of
this row shipped a collision the preview could not show: `route` was optional, the preview passed
none, so the card drew bare while the app wrapped it in a `NavigationLink` whose platform chevron
landed under the badge and ring. A preview that omits what the list passes is a preview of a
different composition; the card now has no optional that lets that happen twice.
Four rules were off and are now ported. The Figma frame
(`SessionLists`, node `17-1156`) settles the trailing edge outright: **no per-row chevron** -
line one ends with the ring, and only the sub-items carry an arrow. So the row is a `Button` that appends its route to the stack's path (the create path
already navigates that way), not a `NavigationLink`: a link draws the chevron the
design has no room for, and `navigationLinkIndicatorVisibility(.hidden)` - annotated iOS 17 via
`@_alwaysEmitIntoClient` - is a **no-op on the iOS 18 runtime** (measured on the 18.5 simulator;
only 26 honours it), so the modifier could not carry a 17.0 deployment target. A list-row button
paints its label in the accent, which the card overrides to `.primary`; every other colour on the
row is explicit already. **Sub-agent rows are simply drawn**, as they are on every other client:
there is no per-row disclosure and no `1/3` chip that was also its handle. A card carries only the
agents, tasks and shells still running (tasks also pending), with no setting. The funnel fills
while a facet filters (`facetFilterCount`). On iOS 26 search
and + float in the bottom bar, like Contacts (`glassToolbar`: `DefaultToolbarItem(kind: .search)`,
Live tab only), and the top bar keeps Servers, Settings and the funnel so the title fits. Before
iOS 26 search is its own top-bar button: the `.searchable` bar is applied only while it is open
(`SessionSearch`), its Cancel closes it, and closing clears the query, so a hidden search can never
be what empties the list. `ViewConfig`'s lenient `init(from:)` lets keys come and go: a config
stored by another build decodes with a new field at its default and a removed one ignored, rather
than failing and resetting every preference the person had. The claim is
**pressed, not asserted**: `WorkerDeckAppUITests` runs the `UIPREVIEW=sessions` fixture and checks
that step rows are there without a press, that a
row's stop button does not open the row, and that the row still pushes (`xcodebuild test … -only-testing:WorkerDeckAppUITests`, in `apps/ios/README.md`).
The **context ring reads off the ring ramp**, not the bar ramp: the web draws two off one
percentage and they turn in different places, so `ringTint` (80/95, neutral below, the core's
`meterSeverity` rule) is the app's, and `usageTint` (70/90, accent below) stays what a
*bar* fills with. A ring that was accent-blue from 1% to 79% had spent the accent saying nothing.
The **working spinner is tinted** (`text-info`) rather than left at the system's grey. And a **running step draws a spinner**, the marker its own card already uses for the same
fact, where it drew a static `circle.dotted`.
The **`···` is drawn, and drawn persistently** - which is a divergence from the dashboard and *not*
one from the frame. The web reveals the same actions on hover; a phone has no hover, so the
alternative to always-there is invisible, and the swipe and the long press are both only found by
someone who already guessed they were there. It rides the trailing edge of line two, laid out by
the same view drawn twice - `SessionOverflowGlyph` sits `.hidden()` at the end of the line,
reserving exactly its own width, and the overlaid button draws the visible copy on top of it, so
nothing is measured and nothing can drift - and its menu comes from **one builder**
(`rowActions(for:model:)`) shared with the long-press menu so the two cannot drift; the trailing
swipe still spells Close/Remove for itself because a swipe button is a different drawing. The
`Menu` is `.tint(Color.secondary)`: a menu paints its label in the accent, and on this row the
accent is a *state* - a running step count wears it. It is pressed by `WorkerDeckAppUITests`,
asserting both halves (a menu came up **and** the list is still on screen), because a press that
misses it opens the session and looks like a working app in a screenshot.
Two other divergences are deliberate. The age stays `4m` against the web's `4m ago` (`Fmt.ago` is the app's
one elapsed spelling). And there is **no selected-card fill** - the phone pushes where the sidebar
selects, so there is no standing selection to draw and no `activeStepKey` to weaken it to grey.
**The sub-agent takeover** is a real navigation push (`navigationDestination(item:)`), and the
one thing that shaped it is a SwiftUI fact worth stating on its own: **a push cancels the covered
view's `.task`**. Measured with a probe app on the simulator (iOS 26.5) - `onDisappear` fires at
the start of the push and the covered `.task` is cancelled ~0.5 s later, at the *end* of the
animation. macOS does not do this, which is probably where the opposite assumption came from. The
obvious shape - "push a destination that reads the already-attached state, the socket lives in
`SessionView`'s `.task`" - would therefore have **detached the socket underneath the takeover**,
freezing the one surface built for watching an agent work, and replayed with a spinner on the way
back. So the attach's lifetime moved into the view model as a **claim count**
(`TranscriptViewModel.holdOpen()`): both views await it, the socket lives while any claim stands,
and because the two appearances overlap in both directions the count never reaches zero across a
push or a pop. Two things that used to hang off `onDisappear` ride the claim transitions instead
- notification suppression and the unread truing-up - since under a push `onDisappear` now fires
*mid-session*, and the approval shown inside the takeover would otherwise ring the phone about
itself. There is never a second attach and never a second reducer.
The frame itself is the web's rule, ported: membership is the kit's `subagentItems`, and the
component owns the same three gates the web transcript (`Transcript.tsx`/`TranscriptRows.tsx`) owns - recap, sticky prompt, and deep-link
focus - because every one of them is keyed to a *full-transcript* index. **The scrubber stays**,
riding the frame's own items and fold with the kit's `ScrubberInput.frameParentId` deciding what
"top level" means (web `scrubber.tsx`, same rule: without it a frame's rail mounted, banded, and
marked nothing), and inside a frame every narration step marks on its own where the conversation
gets one mark per segment. Host **bookmarks** ride in unchanged, and can only because they are
addressed by **item id**: the seam was indices when this paragraph first said they would have to
stay out, and an index means nothing at a level it was not taken at. An id is level-independent,
so both screens pass the *same* set and inside a frame each id resolves against the frame's own
items or draws nothing - the web `TranscriptRows.tsx` rule exactly. A bookmark set on a frame's
child therefore shows at the frame's own offsets there, and on the `Task` row that absorbed it at
top level. The
composer goes and **the approvals stay** (`ApprovalPromptHost`, shared with the session screen), for
the reason `docs/PACKAGES.md` records: a sub-agent's tool calls raise session-level permission
requests, so hiding them deadlocks the agent you are watching. Entry from the transcript is
`TermPress.openSubagent`, attached to the Task header - **a deliberate divergence**: the web keeps
the toggle on the press and puts the takeover in a hover action, and a thumb has no hover, so the
one target goes to the deliberate move and inline task expansion gives way. `frameParentId` threads
planner → height book → plan cache → audit rather than staying cosmetic, because suppressing the
nested step inside a frame changes the wrap and therefore the height, and the book and the drawn
plan must read the same value. A takeover asked for *before its Task exists* (the list knows the
`toolUseId` from the rollup while the transcript is still replaying) is **held until the replay
hold lifts** and only then resolved - so the phone never frames a mid-replay transcript, which is
the risk `_docs/VERIFICATION-DEBT.md` records as unpaid on the web.
**A sub-agent's brief leads its frame** - what the agent was asked, then what it did. The
instruction is never in the stream (the engine puts it in the spawning call's `prompt`), so both
renderers splice it in as a synthetic first row, and it leads the inline task expansion as well as
the takeover. **The clip is a shared rule and one constant per client with the same value**: four
*wrapped* lines, since the web's `line-clamp` already cuts on wrapped lines and so the
char-vs-column divergence `ResultPreview` needed does not arise here. Two divergences that do, both
forced by the model this renderer runs on: the affordance is **explicit** (`… +N lines` under the
four, where the web fades the fourth) because a thumb needs a target that says what it does, and an
*unclipped* brief carries no press at all; and the open state is `ExpansionKey.brief(taskId)` rather
than component-local, because the height book must know every height - the frame row and the inline
twin therefore share one state. Codex draws no brief row at all, enforced where the row is built
rather than where it is drawn: its spawn message is encrypted on the wire, and there is nothing to
show.
Steps are **always drawn**, one full-width row each, in the kit's `sessionSteps` order: agents,
then tasks (the engine's checklist and untyped spawns, `displayedTasks`), then shells. Each kind
draws only what is still running (and, for tasks, pending); failures and completions leave the card.

Each step is its **own full-width row**, a real thumb target where a line inside a two-line row is
not, and `SessionRoute.step` gives each kind its destination: an agent pushes the session with that
agent framed (`subagent:`), a spawned task pushes it revealing that tool call's row (`reveal:`), a
checklist item just opens the session, and a shell opens its terminal (`shell:`). A checklist item
still `in_progress` on a session whose turn has ended (`sessionLive`) draws as **pending**, not
running: the agent forgot to settle it, and a spinner would claim work that is not happening.

A running shell and a task the engine marks `stoppable` carry a **stop button** on their row
(the core's `killShellCall` / `stopTaskCall`, the latter `POST /sessions/:id/tasks/:toolUseId/stop`). It
is a `.borderless` button inside the row's `NavigationLink`, which is what gives it a target of its
own; the UI test presses it and checks nothing was pushed. The card and its steps read as **one
block**: step rows lower the list's minimum row height to 30pt (`defaultMinListRowHeight`), start
their marker on the title's column (leading 40), and no separator runs between the card and its
steps - only under the last one, aligned to the title. The session screen's old `TasksSheet` and
its status-bar count are gone with the web's Tasks dialog.

Three parity ports share one shape worth stating once: **the phone reuses the kit's rule and
supplies its own drawing.** `TerminalTodos` (the `TodoWrite` checklist as the transcript draws it - the
*wire* checklist is now `ChecklistItem` and reaches the phone as a field) and `PlanRequest` (is this
approval a plan?) are ports of `todos.ts` and `plan-request.ts`, and each is the *single* predicate
both of this client's renderers branch on, so the cards prompt and the terminal prompt can never
disagree about what a plan is. The checklist diverges from the web in one place, and the divergence
is the height model: the web counts todo rows whether or not the row is open, because its heights
are the scrubber's estimate, while here the plan **is** the height, so a checklist counted while
open would be a frame around lines nobody paints - it is therefore planned on exactly the condition
it is drawn on, the way a diff already was. A plan's markdown needs a third renderer
(`TerminalPromptMarkdown`): the Cards one scales headings, which this grid cannot afford, and the
planner has the right vocabulary but returns wrapped lines for a height book that a self-sizing
prompt does not have - so the *rules* are copied from `planBlocks` (weight, never size) and the
wrapping deliberately is not. **Image paste** needs a `UITextView` subclass for a reason no amount
of delegate work escapes: `shouldChangeTextIn` sees the text a paste produced and never the
pasteboard it came from, so `paste(_:)` is the only place the clipboard is still whole. It takes
the web's rule that the first image wins and short-circuits the text paste, and adds one the web
has no say in - raw clipboard bytes over `UIPasteboard.image`, because a screenshot is PNG and the
API takes PNG, and decoding to re-encode as JPEG would be a lossy round trip on the single thing
people paste into an agent most.

**Peer messaging** draws on the phone as it does on the web (`docs/ARCHITECTURE.md` §Peer
messaging): `↦ Alpha: ...` for a message that arrived (a `user` item with an `origin`, off the
prompt band, and never a `promptRows` entry, since a turn a peer started is not one the person
did), `↤ Alpha: ...` for a `peers_send`, which the fold keeps out of every run as its own item
block, so it takes a blank line either side like any message. Three things are this renderer's
own. The closed send is one line by construction, `TerminalCells.clipped` to its columns where the
web ellipsises with CSS, and both states are planned because the book must know every height. A
send that fits and has no reply yet carries no press, by the rule `planToolCall` already applies
(a target that visibly does nothing teaches the reader the theme is broken); the reply landing
re-plans the row and the press arrives with it. And the bold name rides `TermLine.attributed` as
an inline presentation intent, which `TerminalTextRun` reads alongside a font's traits: the bridge
to `NSAttributedString` keeps the intent and sets no font, so a cell that read only fonts drew
every inline `**bold**` at body weight.

**The kit does not yet resolve a peer name from the transcript.** Web's `peerNamesOf` /
`peerSendTarget(item, names)` (`docs/GOTCHAS.md` §Peer messaging) let a send that was only
acknowledged by id draw as a name once that peer speaks; `ToolRun.swift`'s `peerSendTarget` reads
the receipt alone, so the phone still shows the short id there. Porting it means threading the map
through `TerminalPlanner`, whose contract is "a pure function of `(row, metrics, expansion)`" - the
map is a session-level fact, so it belongs in that tuple, not in a static.

**The phone draws no list selection**, deliberately: the dashboard paints a card blue and moves
the blue down to a step when a sub-agent is framed, but that needs list and panel on screen
together, and a `NavigationStack` push means the list is gone. So `--row-selected`,
`--row-selected-weak`, `--row-hover` and `--row-active` have no expression here.
`--badge`/`--badge-fg` do (`ListPalette`, beside `VendorPalette`): an unread count wears the tint
while its session is live and drops to the neutral badge once it settles, because the same number
on a finished session is a record rather than a call to look. The old third line spent a third of every row on a labelled `Idle`
badge, which is the state you scan *past*; and the model was printed raw (`claude-opus-5`) where
the other clients say `Opus 5`, so `friendlyModel` was ported into the kit
(`ModelName.swift`, tested against the same examples the TS doc comment states) - the same
person reads all three clients, and a model spelled two ways is the drift the shared view model
exists to prevent. `ContextRing`/`RadialGauge`/`usageTint` moved out of the session screen into
`App/Sources/Support/UsageGauges.swift` when the list started drawing them, and the ring takes a
bare percentage rather than a usage record: the session screen holds a whole `ContextUsage` and a
row holds the compact `ContextReading`, and the percentage is the one number both agree on. On a
row it draws **without its inner label** - two digits inside a 14pt ring are unreadable at arm's
length, and across twenty rows the fill *is* the reading.
The sessions list and unread model are the Rust core's (`SessionList`, `Session.usage()`); the Swift kit keeps only the per-session reads in `SessionList.swift` (`sessionState`, `projectLabel`). The phone's list is **one list across every configured
gateway**, gateway as a facet rather than the frame, with search/facets/group/sort, the subset
line, per-row unread and the app-icon badge summed over the rows the filter is *showing*, Members only, as VS Code
(`SessionList.unseen_total`). The
scope filter is passed `nil` throughout: a phone has no open folders, so it is genuinely inert
rather than hiding everything, and no fake scope is invented to fill the hole. Marks are only
written while a session is on screen *and attached*, with a re-fetch-and-mark on disappear -
the same discipline as the extension's `visibilityChanged`, and the thing an unread badge
silently dies of if you skip it. Rename is `PATCH /sessions/:id` (`UpdateSessionRequest`'s
title is three-state on the wire - set, explicit null to clear, absent to leave alone - so it
is a wrapper enum, not a `String?` that would collapse the last two).
Zero third-party Swift deps; auth is the header transport (no cookie machinery). Assistant text renders through
The **prompts** (permission and `AskUserQuestion`) live in the footer, which is a
`safeAreaInset` - sized to its content, with no scrolling of its own - so a prompt taller than
the screen pushed its own action row past the bottom edge and could not be answered at all. The
`lineLimit`s that used to sit on descriptions and previews were an attempt at the same problem
and made it worse in the way that matters: they hid the text you needed *in order to choose*
while still not bounding the height. So the shape is a capped, scrolling body with the actions
pinned under it (`PromptBodyScroll`), the cap being half the *measured* container rather than a
constant - one that fits an SE wastes half a Pro Max and one tuned for a Pro Max is the original
bug on an SE. Nothing is truncated any more, which is why `toolInputSubject` joins
`toolInputSummary`: the summary's 140-character cap is right for a collapsed transcript row and
wrong for an approval, where the string it clips is the command about to run. Under the terminal
theme they are **their own views** rather than the Cards views restyled - one question at a time
behind a chip strip, ending in a review step, which is bounded by construction where a stacked
form is not; the numbering survives as *structure*, the web's `↑/↓ · 1-3 to choose` hint does
not, there being no keyboard here. `UIPREVIEW=prompts` is the gate, and the claim it tests is
not "does this look right" but **"can it be answered"** - which is what caught the clipped
command. `TerminalTypography.session` is the cell all three terminal surfaces measure against,
the web's `terminalMetrics` lesson stated once here.
Two more mirrors landed with the `sessionState` fix: `SubagentInfo`/`SessionInfo.subagents` had
**never been mirrored at all**, so the phone was not computing the bucket wrongly - it had no
field to compute it from, which is the more interesting half of why that bug survived the rule
being written down. Sub-agents render now: `SessionSteps.swift` ports the shared step model,
`SessionListView` draws the expandable step rows, and a step press lands in the takeover
(`SubagentTakeoverView`) rather than inline expansion - no hover on a thumb.
A **`Menu` in a toolbar closes when its item is re-identified**, and the sessions list's filter
dropdown shut itself on every poll because of it - the menu read `model.adapters`, a property
computed from the session rows, so `@Observable` invalidated it whenever a snapshot was
replaced, and a `ToolbarItem` with no `id` is re-identified when the builder re-runs. Stable
ids, plus a `FilterMenu` that is `Equatable` over plain values and never the model. Worth
remembering as a shape, not an incident: any toolbar control whose body touches polled state
wants both halves. Every section of that dropdown is a submenu that names its value (State, Gateway, Engine, Project:
"All", the one chosen or "N selected"; Sort by), and a facet's toggles keep it open
(`menuActionDismissBehavior(.disabled)`).
`MarkdownBlocks` (headings, lists, quotes, rules, fences; tables stay literal, and anything
unmodelled falls through as prose rather than being lost) - the classifier is **line-local by
design**, because the parser reruns on every streamed delta and a block that changed shape a
token after it appeared would be worse than one that never rendered.
**Rules the releases taught.** A per-event write to observed state on a replay path costs a render
per event: replay went from 1,692 ms to 126 ms once the replay hold's state became
`@ObservationIgnored` (0.17.0), and a drag must not rebuild the rail per touch event. Apple cannot
decode an SVG from bytes, so a project icon the phone must show is a PNG, and the gateway's icon route
must not gain a rasteriser (the cwd is agent-writable). SF Symbol names are validated at build time and
again at runtime, because a wrong name renders nothing.

**When you change the app, push it to the phone**: `apps/ios/scripts/deploy.sh` (build +
install + launch, over Wi-Fi, no cable) - the point is that Tobias can follow along on the real
device rather than read about a simulator screenshot. Add `--no-launch` and it works on a
locked phone; launching needs it unlocked, and the script says so rather than dumping
CoreDevice errors. For a screen that needs a live session to render at all, the `UIPREVIEW`
harness renders it from canned data in the simulator. Both are documented in
`apps/ios/README.md`.

**The core session screen is tested on the plugged-in phone**: `UIPREVIEW=core` plays
`CoreReplayFixture` (60 turns plus one running shell answered in-process) through `CoreSessionView`
with no gateway, and `WorkerDeckAppUITests/CoreTranscriptUITests` drives it with
`xcodebuild test -destination 'id=<hardware UDID>'` (phone unlocked, UI Automation on;
screenshots are taken only under `TEST_RUNNER_WD_UI_SNAPS=1`, and `xcrun xcresulttool export attachments` pulls
them). The simulator runs it too. Extend
the fixture and the test with each slice. The `UIPREVIEW` harness keeps only `core`, `sessions`,
`steps`, `teams`, `projects` and `folders`.

Dependency direction: `protocol ← core ← queue ← server ← cli`, `protocol ← client ← react ← ui ← web`,
`sandbox` a leaf either side may use. The browser side (client/react/ui/apps) must never import
core/server, the Agent SDK, or any model SDK; `client` must never devDep on `react` - that edge is
the build-graph cycle turbo refuses.

Live tool rows mirror the web (`Terminal/LiveTool.swift`): `tool_output` sets `liveTail` on a running call, elapsed is drawn at render time on a 1 s timer with room reserved by the planner so the row never changes height, and "Move to background" lives in the row's long-press menu (WS `background_task`), gated on `capabilities.backgroundTasks` alone (the app has no read-only mode). The composer's "send now" line sends, then backgrounds every foreground task. Unverified on a device.

**Reasoning effort**: the kit decodes `SessionInfo.effort` and `effort_changed` into
`SessionEffort?` (`nil` = not known yet, `.unsupported` = the wire `null`, `.level`), which a plain
`String?` would collapse. The model chip reads `Opus · high`, and the model sheet carries an Effort
group (`Default` plus the running model's levels) that sends `set_effort`. The group is hidden while
the effort is unknown, so a gateway too old to know `set_effort` is never sent one.

**Agents and teams** (Agent Teams phase 5). The kit mirrors `AgentRef`, `AgentInfo`,
`StatusLabel`, `SessionInfo.agent`/`statusLabel`, `GatewayMeta`, the `/agents` routes and
`/meta`, and the team half of the list view model (team units, `teamState`, the context lead, `teamView`, `teamLeads`/`teamMembers`) is the core's `SessionList`. The app draws agents with
`SessionCard`, the web's single-line row for every card (4.7 redesign, `docs/PACKAGES.md` § ui SessionItem): one 36pt
line (4 padding, 28 avatar, 6pt corners) of name (an agent's never truncates, a plain title truncates after its status),
`ModelBadgeView` (core `model_badge`), then the status that gives way first (an agent's `card_status`; a plain session's
status · project · gateway · age), and right of the slack the icon-only step chips (count in the label), the reason
icons (`ReasonIconsView`: shield, hand, circled X) or a Member's unread as plain accent digits (only once its turn
stopped, never beside a reason) then a pinned Member's pin glyph (also never beside a reason; Pin/Unpin is in the
row's long-press menu, `SessionList.toggle_pin`), and the lead's team caret (`TeamCaret`, no tray, no counts). Members sit 20pt in on
elbow tree lines (`CardBackground`: a 2pt trunk under the lead avatar's left third, a stub to each Member's face); a team
draws its grey shared card only while one of its rows is selected (`ListRow.selected`: the row opened last, since a
phone keeps no highlight). A long press peeks
(`CoreSessionPeek`: the live transcript, read-only, marks what it shows read; a tap opens the session through
`PeekCommit`, which adds the UIKit preview-commit callback to SwiftUI's menu delegate at runtime, pinned by
`ListDragUITests.testTapOnThePeekOpensTheSession`) over a plain menu of every verb (no icon bar); the list
uses the web's fixed type scale (`ListType`: 13/12/11, not Dynamic Type) and grey ramp (`ListPalette.fg1..4`), and touch
padding on chips is layout-neutral (`hitPadding`)
and `AgentAvatarView`: an agent draws its face through `FaceView` (the core's draw ops in a `Canvas`, motions under a
30 fps `TimelineView`, paused under Reduce Motion; the canvas keeps a 4-unit margin because the bubble, ring and chip reach
past the 32-unit box), a plain session an engine tile on a solid vendor ground that fills from the bottom with context
use (amber from 40%), status badge top right. An idle or ended face with nothing unread, not selected and not asking
greys out (grayscale, half opacity). Only a card that needs a person itself is tinted orange (`ListRow.needs_you`; a
lead never tints for its team). Group headings draw no count: the fold chevron sits last in the caret's column, a
folded group shows one warning icon when a member needs a person (`fold_summary` is its label), and a lifted heading
folds every group over 220 ms. A lead's session screen draws the fleet strip (`CoreFleetStrip`, the core's `SessionList.fleet`) under
its header: one line per Member that needs you, a tap opens it, Retry start on a failed start (disabled while one is in flight); the list's poll keeps running while a session that
may lead (`SessionList.mayLead`, over the unfiltered rows: an agent that is no one's member, or one not read yet) is on
top of the stack so the strip stays current. Verbs follow the web menu (rename, status, avatar, add to
team (agents only), leave, dissolve, new conversation, conversations, delete agent), from a long
press and swipes (leading rename and new conversation). A project heading's `+` (and its long-press menu) starts New
agent there (only when the gateway runs agents); an empty heading (a registered project with no agents, from the
sessions list's `projects` through `SessionList.set_host`) also draws an X that removes it (`removeProjectCall`). The docked approval or question (`CorePromptCard`) draws in the terminal vocabulary of the web's
`TerminalPermissionPrompt` / `TerminalQuestionPrompt`: numbered `❯ 1.` choice rows, a tab strip with a Submit tab and
a review step for questions (`UIPREVIEW=core UIPREVIEW_CORE=question|permission`). The toolbar `+` is New project (`NewProjectView`: folder,
browse, optional name; `createProjectCall`); agents come from a heading's `+` (a required name, team); there is no New session, no Resume tab and no Make agent, and an unnamed
row never joins a team. Team moves are **same-gateway only**, as on every client. `UIPREVIEW=teams`
draws every state from canned rows.

**Project groups on iOS.** The list always groups by project, like the web and VS Code: a heading carries the
project's icon, name and (across gateways) a gateway badge, its long-press menu starts a new agent there, and a heading
drags to reorder (`move_group`, `reset_group_order` from the filter menu). Ended sessions with no agent fold into the
trailing Earlier group, whose cards name their project (and gateway, when there are several). There is no grouping
choice and no custom groups.

**Drag and drop in the iOS list** (`Sessions/ListDrag.swift`). Hold, then move: the card or heading itself rides
under the finger, vertical only. A lifted heading folds every group over 220 ms and the others slide aside as it passes
them (`move_group` on release). A lifted card leaves the list and a gap as tall as it slides to where it would land,
the web's list drag on the core: `SessionList.begin_drag` marks the dragged card (it folded every other team to its lead until the nsh app's grips
dropped the fold from the core, so this list now drags over the teams as they are), `drag_move` resolves the finger over the frames drawn now (the card's lift frame and `spacer`) through `vm::list_drag` (the port of `row-drag.ts`, goldens `list-drag.*`), and `end_drag` reads
what the drop asks for (`ListDrop`: a join or a reorder inside the team with the renumbered siblings, or a leave). The middle half of an agent's card joins its team (ringed); a Member
reorders inside its team or shows "Leave" outside it; a top-level card never reorders. A
still hold is the long-press menu, a sideways move the swipe.
- SwiftUI's `.contextMenu` makes every gesture on its row, and every `UILongPressGestureRecognizer` around it, wait for
  the menu to fail, which never happens once its press preview starts; that is why `.draggable` never ran on a
  phone. The lift is therefore a custom `UIGestureRecognizer` (`HoldThenMove`, not a long press) installed on the
  List's own `UICollectionView`, found through a hook view in each row, and it reads hit areas from frames the rows
  report in global space (a named coordinate space does not resolve from inside List cells).
- Once lifted it cancels the other recognizers under the finger, but a SwiftUI `Button` still fires its action on
  release, so the list's buttons ignore taps until 0.4 s after a drop (`settled`).
- `UIPREVIEW=list` hosts the real `SessionListView` over `PreviewListGateway`, a `URLProtocol` that serves canned rows
  and applies team moves; `ListDragUITests` drag through it with `press(forDuration:thenDragTo:)` and, with
  `WD_UI_SNAPS=1`, attach screenshots taken off the main thread during the drag. No edge auto-scroll yet.

- **Conversations (protocol 2).** A route is a stable session id and an optional past conversation
  (`SessionRoute.session(.., conversation:)`, drawn by `CoreSessionRoute`). There is no follow: a cut closes the
  socket and the same screen reattaches to conversation n+1; Go to current swaps a past conversation for the live
  screen in place. A notification's n is weighed against a fresh `GET /sessions/:id/conversations` (the route stays
  pending, and is tried again on the next foreground, until it answers); an n that resolved as current rides along
  as `requested`, and if a cut lands before the attach the driver drops the entry and `CoreSessionRoute` reopens n
  read-only with it. A past conversation opens read-only over its own socket (`?conversation=n`): banner from
  `Session.past_view` over one `GET /sessions/:id/conversations` read, no composer, no actions, no read marks
  and no catch-up seam. Every card and the session menu offer one New conversation (gated, hint as subtitle) for
  every live session; an `unconfirmed_input` 409 asks before discard-and-cut (`CoreConversationDialogs`, the
  list's `PendingDiscard`), and a cut refused over a first message of unknown delivery asks Send again or
  Dismiss first. Conversations sheet for any session, rows by n; Past agents (filter menu) open every
  conversation read-only. Send again / Dismiss and Retry start bars show on the session screen only.
- **Every mutating call names its conversation** (chrome / row `conversation`, sent as the generation header):
  list actions, the session menu, MCP actions, a prompt the gateway hands
  back (`take_undelivered`) lands in an empty composer with a notice; staged files re-upload when the session
  moves on.
- **Goals** (`Session/Core/CoreGoal.swift`) read only `SessionChrome.goals` / `.goal`: the session menu's goal
  block (after Sleep; live, current conversation only), the Set goal sheet submits through `set_goal_call`, which
  validates like the web dialog and answers `Refused` with the sentence to show, and the info sheet's goal section
  draws the core's `tokens_text` / `time_text`. Notice rows and the card's goal line need nothing in the app.
- **Bookmarks are per conversation** and a route carries n, so an old one opens its
  past conversation (`address_of`). Read marks and bookmarks are read as UserDefaults strings only; a value of
  the older `Data` shape reads as nothing (client state may reset). `CorePastUITests` over
  `UIPREVIEW=corepast`; fixtures attach with a conversation and a whole capability record, since the core
  decodes neither partially.

## `apps/android`

The Android app's Gradle root (outside pnpm and turbo): **`:core`**, an Android library over
`crates/ffi`, and **`:app`** (`bi.atomic.workerdeck`, Compose + Material 3, minSdk 28), the app.

- **Nothing here is logic.** Kotlin decodes the core's byte snapshots (`Snapshots.kt`, layout in
  `docs/NATIVE-CORE-SNAPSHOTS.md`, run offsets turned from UTF-8 bytes into UTF-16 units) and owns
  the session thread (`SessionWorker.kt`). A computation iOS does in Swift is ported to Rust first.
- **`SessionWorker` is the calling pattern.** One thread owns the `Session`; frames from any thread
  queue up and cross as one `receivedBatch` (a UniFFI call costs 8 to 20 us, so a replay must not
  cross per frame). It serves `WakeAt` itself with one timer and hands the host only the effects it
  acts on, on the session thread.
- **The sessions list is the core's `SessionList`.** The app hands it each gateway's raw
  `GET /v1/sessions` body and gets display-ready groups and rows back; the view config and the
  read watermarks go in and out as JSON the app only persists. A body that is not a session list
  (a wrong key falls through to the dashboard's HTML) leaves the last reading in place, and a
  single session that does not decode is skipped, never the whole list.
- **A session lives as long as its screen.** `SessionModel` is a plain object the screen
  `remember`s and closes in `DisposableEffect` (its `close()` parks the core `Session`, so the next open resumes from the
  transcript cache, keyed by `Transport.cacheScope` and the session id, on disk in `cacheDir` from `MainActivity`), not an Activity-scoped ViewModel (that kept every
  opened session streaming). `SessionWorker` is a no-op after `close()`: a late socket callback
  must never throw on OkHttp's thread. Socket callbacks are matched by a generation number, not by
  reference, because they can fire before the worker stores the socket. Only the parts a
  `Changed` names are re-read (a replay's progress ticks never re-read the layout).
- **Decoding never loses a session to a newer gateway.** Every REST enum in the core has an
  `Unknown` fallback, missing `EngineCapabilities` fields default to "not supported", the list
  reports how many sessions it skipped, and an `attached` frame the reader cannot follow surfaces
  as a protocol error instead of leaving the session connecting forever.
- **Tones and bands are names.** A transcript line carries them as bytes; `tone_names()` /
  `band_names()` say which byte is which, so `Palette.kt` keys its colours (from
  `packages/ui` `terminal.css`) on the name and never mirrors the enum order.
- **Every transcript line is pinned to the grid height** (`Modifier.height(line)`): a Compose
  `Text` measures a blank line shorter than its `lineHeight`, which opened gaps between rows.
- **The look is the iOS app's terminal theme** (`ui/Theme.kt`): system black or white, the VS Code
  blue accent, iOS semantic tints for status, dynamic colour off so every phone matches the other
  clients. Material 3 supplies the components (centered top bars, menus, icons), not the palette.
- **The session footer is a status strip over a docked composer**, as on iOS: one accent rule along
  the composer's top (magenta in shell mode), a gutter cell on the transcript's marker column
  (`❯`, `✕` to interrupt while busy, `$` to leave shell mode), the field, and the `↵` cell. What
  the strip and the composer read is the core's `Session.chrome()`; the core flags `chrome` in
  `Changed` whenever that record moves, including on status events. The composer itself is the
  core's FFI `Composer` (`session/ComposerModel.kt`, the iOS `ComposerModel` mirror): token tint,
  `/ # @` completions (the core names the debounced file search; Kotlin waits, checks the
  generation, performs), attachments (refusal, `imagePlan` keep-or-JPEG, upload, chips), shell mode
  via `leadingTrigger`, the note and Send now (`view().wakeAt`). Kotlin holds no composer rule.
  `@` needs host files on the gateway: a 404 switches file search off for that screen.
- **New project** (`sessions/NewProjectScreen.kt`) is the list's `+`: folder (browse, recents), optional name,
  `createProjectCall`. An empty project heading draws an X (`removeProjectCall`).
- **New agent is the core's `CreateForm`** (`sessions/CreateModel.kt`, `CreateScreen.kt`), behind a project
  heading's `+`, listing only gateways whose `/meta` (fed by `SessionsModel`) says they run
  agents; hidden when none does. There is no New session, no resume and no Make agent. Kotlin moves bytes and keeps the per-gateway recent folders; every field rule, the sheets'
  rows and the request are the core's. The folder picker is `HostFiles.folders()` (`sessions/FolderPicker.kt`).
- **Meters, extras and files are core readings too.** The status strip's rings and the Context/Usage sheets draw
  `Session.usage(now)` (`session/UsageSheets.kt`); `SessionModel` polls `GET /v1/profiles` every 60 s only once a
  reading names a profile with plan windows, seeds a new screen from that gateway's last body, and stops on a 404. The
  session menu's Session info, MCP servers and Skills sheets (`session/ExtrasSheets.kt`) read `session_extras` from
  `GET /sessions/:id`, the core `McpServers` (wrapped by `McpModel`, whose `revision` is the only recompose signal) and
  `skill_sections`; their pages are a stack that system back pops. Files (`session/HostFilesScreen.kt`) is
  `HostFiles.session(cwd)` plus `HostFileEditor`, offered only when the session record says files are served.
- **Read marks carry item counts, and a reopened session catches up.** Opening a row reads `SessionList.since` before
  the list's `markSeen` moves it; `SessionsModel` holds that mark (a rotation redraws the same seam) and the screen
  hands it to `Session.set_recap`. While the screen is started it marks with `Session.seen()`; on stop and on leave
  it trues the mark up once from a fresh `GET /sessions/:id` (`SessionList.mark_session`), labelling the item count
  with the conversation the screen rendered (`SeenCounts.conversation`), never the body's: after a cut the body names
  the next one, and such a body raises no lifetime counter (it counts what the screen never drew). `set_recap` takes the mark's conversation and the core recaps from the top when another one is
  attached (`catch_up_items`, the TS `catchUpItems`); iOS does the same. `Session.catch_up()` is the
  bar above the composer (jump puts the seam at the top, dismiss clears the recap); rows above the seam draw at 45%,
  as on iOS. No setting gates it (iOS has a Catch-up mode toggle; Android has no settings screen).
- **Both native apps serve Claude and Codex sessions only** (Tobias, 2026-10-17). Provider (AI SDK) sessions are a
  web and embedding concern: their file store and `file_delivered` downloads have no UI on iOS or Android.
- **Approvals and questions dock above the status strip** (`session/PromptView.kt`), drawn like the
  iOS terminal prompts: a strip ruled in the prompt's tint, a body that scrolls under a cap of half
  the screen (220 dp floor), and the actions pinned below it. Only the head of the queue is drawn,
  with "1 of N waiting" above it. Everything it shows comes from the core's `Session.prompt()`
  (`Changed.prompt` says when to re-read): the kind (permission, plan, shell, question), the
  heading, the whole tool subject, the three choices and their words, and the parsed questions.
  A plan's markdown is laid out by the planner (`promptPlanLines`, the `transcript_lines` shape),
  so it reads in the transcript's own vocabulary. Question selections toggle and read through the
  core (`toggleLabel`, `toggleOther`, `answerText`) and go back as `answer(requestId, selections)`,
  which allows with the tool input plus `answers`; Dismiss denies with the iOS message.
- **The model and mode chips open bottom sheets** (`session/PickerSheets.kt`) in the iOS shape;
  every row (title, summary, checked, DEFAULT, greyed bypass) is the core's `Session.modelPicker()` /
  `modePicker()`, re-read with `chrome`. Codex sends no `capabilities` event, so the core fetches
  `GET /profiles` once on attach (a `Request` with `scoped = false`, under the API base rather than
  the session) and offers the profile's catalog instead.
- **Engine marks are vector drawables** generated from `packages/ui`'s `EngineIcon.tsx` by
  `apps/android/scripts/gen-engine-marks.mjs` (checked in, like the iOS imagesets). Which mark and
  whether it or the model name wears the vendor colour is the core's (`ListRow.mark`,
  `markTinted`, `nameTinted`); an unrecognised engine draws nothing.
- **Shells open on a Canvas** (`session/ShellScreen.kt`): pressing a shell row emits `OpenShell`
  (navigation has `shells` on), and the screen draws the core's `shell_window` with one
  `drawText` per run, advancing by the run's `columns`. The scroll position is the core's
  (`shell_scroll`, an anchor on an absolute line number, so a reader scrolled back keeps their
  lines while output arrives, and a clear or the 1000-line ring dropping lines clamps instead of
  underflowing); any typed key snaps back to the live screen. Runs are clipped to the canvas, because until the
  core answers a resize the grid can be larger than the canvas and `drawText` throws for a box that
  starts outside it. Typing goes through a 1 dp scratch field whose changes are diffed against its
  last value by the core's `ime_edit` (one backspace per removed code point, so deleting an emoji
  never erases the character before it); resetting it mid-composition is what garbled
  Gboard input, so it only resets outside one. Hardware Enter, Tab, Escape and arrows go straight
  through as keys; the control strip mirrors iOS (esc, tab, armed ctrl, ^C, arrows, keyboard).
- **Agents draw their face** (`sessions/Face.kt`, from `AgentAvatar.kt`): the core's draw ops on a Compose `Canvas`,
  40 dp on an agent card (with the context tide) and 20 dp on a team member; motions tick at 30 fps from `withFrameNanos`
  and stop at animator scale 0. A plain session keeps the dashed engine tile with its badge. The `pnpm android dev`
  emulator runs under `taskpolicy -b` and its GPU takes seconds per frame, which trips System UI ANRs with or without
  the loops: judge frame cost on a phone.
- **The activity keeps itself across configuration changes** (`android:configChanges` in the
  manifest): a theme switch or a rotation would otherwise recreate it, rebuild the screen's
  `SessionModel`, reconnect, replay and drop an open shell. `onConfigurationChanged` re-derives the
  system bar icon colours.
- **Teams are Auto** (`teamView` in the core, goldens `session-list.team-view.json`): a lead's
  row carries its `tray` (four Members, or three and `tray_overflow`, as on the web), `team_expanded`,
  `team_attention` and `team_summary` (the tray line); every row carries `needs_you` (the tint: its own attention only, a lead never tints for its team), `selected` and `reasons` (one
  chip each, `danger` for a failure). Auto has no clock: a Member draws only while it needs a person (drawn first) or runs a turn. A phone has no
  lasting highlight, so the Member opened last counts as selected (`SessionList.select`), as on iOS.
  A pinned Member (`SessionList.toggle_pin`, the row's `pinned`) stays drawn too; Android has no pin control yet.
  A lead's session screen draws the fleet strip (`session/FleetStrip.kt`, `SessionList.fleet`) under its header,
  current conversation only: one line per Member that needs you, a tap opens it, Retry start on a failed start. The
  list's poll lives in `SessionsModel` and never stops while a session is open; the strip recomputes on
  `SessionsUi.revision` (bumped on every unfiltered read), never on the filtered groups, which a search can hold still.
- **The sessions list draws the web's `SessionItem`** (`sessions/SessionCard.kt`, `SessionsList.kt`): 48 dp
  agent cards (4 padding, 40 face, two 20 lines, no time, no dividers, 4 dp apart; line one the name and the
  `ModelBadge` from `ListRow.model_badge`, line two `card_status`, fg-3 only when `card_status_is_label`), 28 dp
  Members in one row (20 face, name capped at 60%, 12 sp badge, the status truncating first), the gutter card for plain
  sessions or, once any row is an agent, the engine tile in the agent shape (`ListRow.tile` is gone; the 4.7 port is next); step chips per fold
  kind (`ListRow.chips`, `SessionList.toggleSteps`), the unfolded kinds' rows under the card. A team that shows a
  Member is one nested card (`cardUnits`). Headings fold
  every group, keep a project's own case, badge its gateway and offer `+` (create in that cwd). The colours are
  the web theme's tokens (`listTones`). A still long press peeks (`sessions/SessionPeek.kt`): the list blurs (API 31+,
  a darker scrim below), the live transcript shows read-only and marks what it shows read, as on the session screen,
  a tap on it opens the session, a tap outside or Back dismisses, and below it sit iOS's icon row (Rename, Status, New)
  and its action list (`peekActions`). Long press and drag moves a heading onto
  another (`moveGroup`, Reset group order in the gateway menu) or a card onto a lead it may join (`teamLeads`),
  and a Member let go outside its team card leaves it (`ListGestures.kt`). Swipes mirror iOS `RowChrome`.
- **A long-press on a transcript row opens its menu** (`session/RowMenuItems.kt`): the core's
  `row_menu` decides what the row bookmarks (its head item), copies (its source, never the drawn
  lines) and moves to the background (only with the `backgroundTasks` capability). Bookmarks are the
  core's `Bookmarks` (the web's `workerdeck.bookmarks.v1` rules) kept as JSON in prefs, dropped with
  their gateway, and the scrubber rail draws them.
- **The scrubber rail** (`session/ScrubberRail.kt`) is a Canvas over the transcript's right edge,
  in the session and the takeover (a takeover draws no bookmarks, as on the web). The core owns
  everything it decides (`wd_native::scrubber`, a port of the web's marks, clusters and peek, held
  to TS goldens): clusters (`Session.scrubber` / `frame_scrubber`), the peek, the band
  (`scrub_band`), the press hit-test (`scrub_hit`, `scrub_target`), the drag offset (`scrub_offset`)
  and, Android only so far, `scrub_pad`: a transcript shorter than the screen sits at its foot, so
  the rail moves down with it. A drag scrubs and peeks, a clean press jumps to a mark (its row at
  the top) or scrolls to that point; the approval pin goes to the bottom.
- **Pairing**: base URL + auth key (`Authorization: Bearer`), each key sealed with an AES-GCM key
  that never leaves the Android Keystore. Several gateways merge into one list; the gateway menu adds
  and forgets them, a row names its gateway only when there is more than one (core `shows_gateway`),
  and two on one host are named by `host:port` (`gateway_names`). The emulator reaches a loopback
  gateway at `10.0.2.2`. A single-gateway pairing from before multi-gateway is not imported; it is ignored.
- **Generated, never committed**: the UniFFI Kotlin (`uniffiKotlin`, from the host library's
  metadata) and `libwdffi.so` for arm64-v8a and x86_64 (`cargoNdk`). The JVM unit tests load the
  host build of `libwdffi` through JNA, so they drive the real core without an emulator.

- **Conversations (protocol 2).** Mirrors iOS on the same FFI (`sessions/ConversationCalls.kt`,
  `ConversationsSheet.kt`, `session/ConversationBars.kt`). The saved route is host, session id, title, then
  the conversation (`current`, or a past one's n) and the entry parts; no follow, no successor, no composer
  hand-over: a cut reattaches the same `SessionModel`, which re-uploads staged files and puts a handed-back
  prompt into an empty draft. A past conversation is a `SessionModel(.., history = n)` over its own socket,
  read-only, with the banner and Go to current, and moves no read mark. Row and session menus: New conversation
  (every live session, gated), Conversations (any session), Delete agent... on named sessions; the
  `unconfirmed_input` 409 opens a discard dialog, a cut refused over an uncertain first message asks Send again
  or Dismiss. Every mutating call carries the conversation (`GatewayClient` sets the generation header).
  Bookmarks are per conversation (`SessionBookmarks` over the attached n). Past agents sit in the gateway menu.
  Goals (`session/Goals.kt`) mirror iOS over the same `SessionChrome.goals` / `.goal` and `set_goal_call`; the
  block sits after New conversation (the menu has no Sleep).
  Send again / Dismiss and Retry start on the session screen. The list floats a search field (core `SessionList.setSearch`, cleared at
  launch and by Back first) and the New `+` menu in a bottom bar, like iOS 26; the gateway menu stays on top.

## `apps/native`

The Native Shell app that replaces `apps/ios` and `apps/android`, in progress on branch `feat/native-app`. Rules so
far:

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
  keys), keyed by request id so a new prompt resets its fields. The card is a `Scroll` with the height cap on the
  `Scroll` itself: a cap on a wrapper lets the `Scroll` grow to its content and never scroll.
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
  when toggling. Copy uses the core's text. Select Text opens the planned lines in a selectable dialog because the transcript draws on a Canvas.
- Transcript pictures load per box as rows mount: Swift calls `wd_transcript_image(handle, request, …)`, the worker
  resolves the tool-result or host path, nsh `fetch` brings the bytes with the gateway's key (a `/fs/read` answer is
  decoded through `host_image_base64`), and `wd_transcript_image_done` hands them to a shared `NSCache` on main. The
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
  reorderable; `SessionsView.archived` carries them, so drags and the group order never see them. A project heading's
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
