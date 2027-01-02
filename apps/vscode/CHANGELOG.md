# Changelog

All notable changes to the WorkerDeck VS Code extension are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the extension is versioned in lockstep
with the `@workerdeck/*` packages it is built from, so a version here is the same release as the
gateway and protocol it talks to.

## [Unreleased]

### Added

- **Search is back** (removed in 5.0.0). It searches the folder the Files view shows, on this machine or on a remote gateway: an
  agent click picks its project, a worktree row picks that worktree. VS Code's own Search cannot read a remote gateway's folder.
  Replace with preview, *Find in Folder...* in Files and the `workerdeck.search.*` commands are back too. Needs a gateway of the same version.
- **Shells that survive a reset:** an agent can start a shell as persistent, such as a dev server. It keeps running through `/clear`
  and the agent's own resets, and the new conversation knows about it.
- **Widgets in the chat:** an agent can draw an interactive page right in the conversation, such as a before/after slider, a chart, a
  form that answers it, or a card from one of your custom panels. Widgets run only while they are near the view.
- **Custom panels:** ask any agent for a panel ("build me a Kanban board") and it becomes a real VS Code panel with its own
  name, icon and buttons. Panels use React and WorkerDeck's own components, and can message and create agents. You are asked
  once before a new panel is added. For agents on this machine's gateway.
- **Agents know when their context fills up:** the gateway tells an agent once when its row turns orange and once when it turns red,
  so it can plan a handoff. A faint line in the chat shows what it was told. `"contextNotices": false` in the agent's settings
  turns it off.
- **Auto-compact per agent:** `"autoCompact": "on"` or `"off"` in the agent's settings. The row shows a faint track that ends
  where the agent compacts by itself. Codex cannot turn it off, so `"off"` compacts as late as the model allows there.
- **Cmd/Ctrl+click finds more paths:** a path that does not exist as written is looked up in the project folder, in folders
  named nearby in the text, then by a file search. Several matches show a list. `~/` paths and folders work too.
- Cmd/Ctrl+click on a folder opens it in Finder, and on an `.html` file opens it in the browser. On a remote gateway a folder
  opens in the Files view and `.html` as text.
- **Context breakdown for Codex and Gemini agents,** estimated from their own session files. Every row opens to show its
  largest files, servers, skills or tools. Content that is only loaded on demand is listed apart from what fills the window.

### Fixed

- **File links with `../`** in a message opened nothing and read `[blocked]`, and images with such a path did not show. Both work now.
- The Context view keeps its breakdown while a Claude agent works; it used to show only the total until the turn ended.

### Changed

- **New avatars:** every agent is a paper-folded animal in its own colour, and the symbol on its face shows what it is
  doing. Robots are replaced on the first gateway start. *Change avatar* picks the animal and the colour; it needs a gateway
  of the same version.
- **Context use fills the agent's row** from the left, from 20%. It turns amber at 30% and coral at 50%. An agent that compacts
  by itself always shows it, and turns amber shortly before it compacts.
- Codex agents measure their context against the model's full window (872k), not the 258k Codex works in by default.
- A selected agent is shown by its background only, without an outline.
- WorkerDeck has a new logo, a folded fox, in the activity bar and on the Marketplace.
- **Archived Projects** starts with every project collapsed and sorts them by name, across gateways.

### Fixed

- Images an agent shows from a temp folder, or over 1 MB, no longer read "image unavailable", and one shown from now on
  stays visible after its file is deleted. Needs a gateway of the same version.
- A parked question's first option is no longer always marked as recommended, and a marked one no longer says it twice.
  The agent decides, and its "(recommended)" is shown in blue, in approval and question prompts too.

## [5.6.0] - 2026-12-22

### Added

- Agents can park questions and keep working. The cards wait above the message box, survive a context reset, and
  your answer reaches the agent as a message, even when it was asleep. Minimize a card and reopen it from the
  **? N questions** button or the window status bar (`workerdeck.statusBar.questions`).
- An agent that waits only on your answer shows **Asking a question** instead of asking for approval.

### Changed

- Question cards keep their buttons in view while the body scrolls, and move into a resizable right-hand column when
  the panel is at least 900 px wide.
- The bubble on a working agent's avatar is white with dark dots, so it is easier to spot.
- Opus 5.6 and Sonnet 5.6 are the `opus` and `sonnet` models (agent SDK 0.3.354), and Sonnet 5.6 is the default
  for a new session that names no model. Opus 5.5 and Sonnet 5.5 stay in the full list; Sonnet 4.6 left it.
- Codex is 0.179.0.

### Fixed

- The Files panel honours `files.exclude` from its root folder's `.vscode/settings.json` when the window does not
  have that folder open.
- Usage limits pushed during a turn show the right percentage, and setup-token profiles show the weekly Fable window.

## [5.5.0] - 2026-12-18

### Changed

- Opening an agent that was asleep is faster: the gateway keeps a parsed copy of each Claude conversation's history,
  so a wake no longer re-reads the whole transcript (measured on a remote gateway: 20 to 120 ms instead of 0.3 to
  1.2 s).

### Fixed

- An agent on a Claude profile with its own config folder no longer wakes with an empty transcript.

## [5.4.0] - 2026-12-17

### Added

- Reopening an agent shows its transcript at once: the last 16 transcripts are kept in the extension's storage, so
  a closed tab or a window reload paints from that copy and fetches only what happened since (measured on a remote
  gateway: 0.2 s and a few KiB instead of 0.6 to 1.7 s and up to 1 MB). The web dashboard does the same in the
  browser.

## [5.3.0] - 2026-12-17

### Added

- Agent panels open faster on a remote gateway: the gateway compresses its API responses and the dashboard's files
  (the 4 MB editor bundle goes out at 0.86 MB), sends a session's history in a few large frames instead of one per
  event, and leaves out per-message usage and thinking signatures that no panel draws.
- `workerdeck.debug.attachTiming` logs how long each agent panel takes from attach to showing its transcript.

### Changed

- Oversized tool results replay as a 2,500-character head (was 8,000); the full result is still one click away.

## [5.2.1] - 2026-12-15

### Fixed

- A reset with a prompt keeps the agent fresh only until the first input after its kickoff, even when
  that input arrives mid-turn.

## [5.2.0] - 2026-12-15

### Added

- **Fresh agents.** A clear or reset zeroes the agent's unread count, and an agent with no turn since
  its last clear or reset shows a sparkle in the Agents list. A lead's reset with a prompt keeps the
  member fresh through the kickoff it hands over.
- **MCP server sign-in** through the Claude CLI's own OAuth flow, with a sign-in hint on a server that
  needs it.
- A new Gemini session starts in Auto where the profile offers it (Google Cloud sign-in).
- The session empty state is terminal-style with the WorkerDeck logo, and after a context reset it
  shows the reset line.
- The iOS and Android app is rebuilt on Native Shell (`apps/native`); the old SwiftUI and Compose apps
  are retired.

### Changed

- Peer messages no longer stop after twelve hops without a person.

### Fixed

- Plan usage windows without a reading stay visible with their status and reset time, with no fake
  fill; a profile signed in with `claude setup-token` explains why it cannot read usage.
- A hanging read no longer leaves the Agents list empty until a reload.
- An approval asked between turns settles back to idle.
- The gateway no longer stops on an unhandled rejection or an uncaught exception, and no longer
  crashes on a message sent to a Gemini agent while a card waits.
- The gateway's own tools no longer raise an approval card in Gemini sessions.
- Views moved out of the WorkerDeck container drop the WorkerDeck prefix.

## [5.1.0] - 2026-12-14

### Added

- **Leads build their own team.** A lead can propose a new member (`agent_create`), change or remove
  its own members (`agent_update`, `agent_remove`) and list profiles (`profiles_list`). Each proposal
  is a card you allow or deny; a temporary member reports with `agent_done` and retires, and
  *Keep Agent* on its card turns it into a permanent one. Past agents show a temporary member's
  handoff.
- **What each agent is doing now.** The Agents list shows each agent's current activity, *Waiting
  for approval* in yellow, and nothing when idle.
- **Presence.** The session panel shows who else is watching (viewer faces and *N here* on the live
  bar), typing bars, and reactions under transcript rows; agent rows show viewer faces.
  `workerdeck.showMyPresence` turns your own presence off.
- Set `workerdeck.personPicture` to a PNG, JPEG, WebP or GIF file up to 512 KiB to show your picture on
  messages, approvals, reactions and viewer lists. Clear the setting to remove your upload.
- **Experience transcript look** behind `workerdeck.transcript.experience`.
- **WorkerDeck: Apply Recommended Layout**, and the recommended layout as the manifest defaults.

### Changed

- Files and Search scope to the project in the agent's worktree; a worktree row in the Agents view
  picks the scope until the next agent click.

### Fixed

- High Contrast Light webviews get the light palette.
- Markdown links to host files no longer render as blocked.

## [5.0.0] - 2026-12-11

### Added

- **Paired gateways.** The Gateways view pairs this gateway with another one from its pairing link
  (*Pair Gateway...*), renames it, lists each pair with its link state, and unpairs. Agents on a
  paired gateway draw under their leads, and an agent can join a lead on a paired gateway by drag
  or *Add to team*.
- **Exposure.** *Paired Gateways...* on an agent sets who on paired gateways may see it: not
  exposed, peek, or full (asks first on a bypass or dontAsk agent).
- **Your name.** `workerdeck.person` names you in sessions other people join.

- **Projects stand on their own.** *New Project* (the `+` in the Agents title bar) picks a gateway
  and a folder and optionally names the project (written to the folder's `.workerdeck.json` when it
  has none); it creates no agent. The gateway keeps the project in its own registry, so the heading
  stays with no agents under it, and an empty heading has a remove button. A heading's `+` starts an
  agent in that project.
- **Archive a project.** A project heading's archive button moves the whole project, every agent in
  it, to the *Archived Projects* view below Agents; its restore button brings it back.
- **Git worktrees under their project.** A session in a linked worktree belongs to its main
  worktree's project. A heading that holds a git worktree gets a branch button that rolls the
  project's worktrees out under the heading, with their branch, dirty and ahead/behind state and the
  agents or shells in each; a worktree nobody uses can be removed after a preflight that lists what
  would be lost.
- **The gateway tools reach Gemini sessions** (peers, shells, goals, status) over a loopback MCP
  server.
- **The stop and restart warning names the working agents** and the agent each running shell
  belongs to.
- **Host Mode runs on the `workerdeck service`** gateway (a macOS LaunchAgent), and its login items
  use the stored key on loopback (`--require-auth-key`).

### Changed

- Claude sessions run on Claude Code 2.1.337 (agent SDK 0.3.337), Codex sessions on codex 0.174.
- **Clients create agents only.** Every create form makes a named agent, and an agent keeps its name.
- **The list always groups by project.** The Group selector, custom groups and the gateway and
  adapter sorts are gone; the list sorts by recent, name or state.
- **A team in Auto shows its working members too**, and members that need you draw first.
- **The context fill cautions in amber from 30% and turns coral from 50%**, on every avatar
  including team members'.
- **The pinned prompt docks to the top edge** and pins only your own prompts.
- The keep-awake line moved into the Gateways status item's tooltip.
- Every agent's instructions open with its name.
- The context meter survives a dormant wake and a restart, and the Codex meter moves
  during a turn.

### Removed

- **Hot reload.** The *Hot-Reload Server* command, `workerdeck --hot-reload` and `workerdeck reload`
  are gone; a gateway update needs a restart.
- **The agent brief.** *Edit Brief* and an agent's standing instructions are gone.
- **Per-agent archive**, replaced by project archive.
- **The Search view.** The Agent Search activity-bar view, its `workerdeck.search.*` commands, the
  *Find in Folder...* Files menu entry and the Cmd+Shift+F and Cmd+Shift+H keybindings are gone
  (they returned after 5.6.0). The gateway's `POST /v1/fs/search` route and the `hostFiles.ripgrep`
  option went with it.
- **Profile editing.** *Add Profile* and the edit and delete flows (Claude account connect, Codex
  device login, Gemini key, Google Cloud project picker) are gone; the Profiles view stays as a
  read-only list. *Profiles* (`workerdeck.manageProfiles`) is now *Open Profiles in Dashboard*
  (`workerdeck.profiles.openDashboard`), also in the view's title and on each row; `workerdeck.addProfile`
  is removed.
- **The npx launch path.** `workerdeck.host.useNpx` and `workerdeck.host.npxSpec` are gone: Host Mode
  needs an installed `workerdeck` (`npm install -g workerdeck`) or `workerdeck.host.binaryPath`.
- **`workerdeck.transcriptVariant`.** The terminal is the only way the agent panel draws; the Cards
  style and its setting are gone.

### Fixed

- The scrubber marks every Agent/Task dispatch, with or without streamed rows.
- A URL inside inline code is a link, so Cmd+click opens it.

## [4.8.0] - 2026-11-27

### Added

- **A team lead can reset a member's context.** `peers_reset` clears one of the lead's own members
  at the end of its current turn and can hand it a first message, which arrives as a message from
  the lead, never as yours. It is refused while the member waits on an approval or on you, or has a
  running shell, and it shares the member's own reset limits.
- **GPT-6.2 Sol and GPT-6.2 Astra.** Codex sessions offer both, with GPT-6.2 Sol as the new
  default, and both are priced in the cost and usage meters.

### Changed

- **Requires VS Code 1.146 or newer.**
- Claude sessions run on Claude Code 2.1.328 (agent SDK 0.3.328), Codex sessions on codex 0.170.

## [4.5.0] - 2026-11-10

### Added

- **Fable 5.2.** The *fable* model now means Fable 5.2, with Fable 5.1 kept under *More models*.
  Fable 5.2 and Mythos 5.2 are priced in the cost and usage meters.
- **Models your account unlocks show in the create forms.** The gateway asks each Claude profile's
  account for its model list at startup and on a profile save (no prompt, no tokens) and learns it
  from every session, so a model only some accounts hold (Mythos 5.1, behind the Cyber Verification
  Program) is offered in *New Agent* for exactly those profiles. The shipped catalog stays the base.
- **The Claude context meter moves during a turn.** It updates from each reply's usage instead of
  holding its opening number until the turn ends; the exact reading still lands at turn end.

### Changed

- **Requires VS Code 1.145 or newer.**
- Claude sessions run on Claude Code 2.1.321 (agent SDK 0.3.321), Codex sessions on codex 0.167.

## [4.4.0] - 2026-11-09

### Changed

- **Codex sessions speak MCP 2026-07-28.** WorkerDeck starts codex with `features.mcp_2026_07_28`, so
  MCP servers that accept only the 2026-07-28 protocol (Silkweave 7) keep their tools in Codex sessions.
- **Teams surface members only when they need you.** A member draws under its lead while an
  approval waits, it failed, or it set a status with `waitingOn: "human"`; working, unread and idle
  members sit in the lead's tray (the 5 second linger is gone). Cards carry an *Approval*, *Failed*
  or *Blocked* chip, the lead counts the members that need you, and the *Needs attention* filter and
  group include failed and blocked sessions. Same on iOS and Android.
- **The lead's fleet strip.** A lead's panel lists its members that need you above the transcript
  (reason chip, the approval count, failure or blocked status); a click opens the member, and a
  member whose new conversation failed to start gets *Retry*. Same on iOS and Android.
- **A blocked agent pushes.** Setting `waitingOn: "human"` sends a `session_blocked` notification
  (webhook and iOS push, high priority, the status text as its body), once per stretch. On iOS it
  follows the *Approvals* switch. Approvals and failures already pushed.
- **Answering a blocked agent unblocks it.** Your next message to an agent that set `waitingOn: "human"`
  drops the flag (the status text stays), so it no longer reads as *Blocked* while it works on your
  answer. Messages from other agents do not.

### Added

- **Smaller session opens.** The gateway compresses WebSocket frames (permessage-deflate), about 3x
  less data when a session replays; the iOS and Android apps also keep the last 16 transcripts
  cached in memory and on disk, so reopening one is near instant.
- **Session goals.** Give a Claude or Codex session a condition to work toward across turns: *Set
  goal…*, *Clear goal* and (Codex) *Pause goal* / *Resume goal* in the card menu, a token budget for
  Codex goals, a transcript line per step (set, not met yet, met, failed, paused, cleared), the goal on
  the agent card and its details in Session info. Agents get `goal_get`, `goal_set`, `goal_clear` and
  `goal_pause` for their own goal or their members'; a goal a person set is locked against agents
  until it is met or failed. REST `GET/POST/DELETE /v1/sessions/:id/goal`, `POST .../goal/pause`.
- **Engine version in Session info.** The info dialog (and the iOS and Android info sheets) shows
  the version of the engine running the session: Claude Code's for a Claude session, codex's for a
  Codex one.
- **Lost transcript writes are reported.** When Claude Code cannot save a session's transcript or
  `~/.claude.json` because the disk is full or over quota, the session shows an error notice that
  a later resume may miss part of the conversation.

## [4.3.0] - 2026-11-06

### Added

- **MCP servers that come back.** A Claude agent reconnects any MCP server that was down when its
  engine started the next time you message it, and can do it itself with `mcp_reconnect`. After an
  agent installs a new server it calls `mcp_reload`: a Claude engine restarts on the same
  conversation when the turn ends (the card never shows it asleep), a Codex engine re-reads its MCP
  config in place, mid-turn.
- **GPT-6.1 Terra** in the Codex model picker.
- **Agent Search.** A Search view of its own in the activity bar for the open session's folder,
  local or on a remote gateway: match case, whole word, regex, files to include and exclude, the
  ignore-files toggle, list or tree results, dismiss, and replace (one, per file, all) with Preserve
  Case and the Replace Preview diff. Cmd+Shift+F and Cmd+Shift+H open it in a window with no folder.
- **Find in Folder...** in Agent Files' context menu searches that folder in Agent Search.

### Changed

- **Engines upgraded**: Claude Agent SDK 0.3.318 (Claude Code 2.1.318) and Codex 0.166.0.

### Fixed

- **Stopping or restarting Host Mode no longer kills agent engines mid-drain**: the stop signal goes
  to the gateway alone unless it was launched with npx, and a session whose engine dies during the
  shutdown drain keeps its runtime.
- **An engine that crashes after a completed turn stays resumable** (the card shows asleep and the
  next message resumes it) instead of failing the session.
- **New conversation works on a session that lost its runtime.**

## [4.2.0] - 2026-11-04

### Changed

- **Agent cards name their model with a small badge** after the agent's name: the vendor mark, a
  letter and the version (Opus 5.5 reads O⁵·⁵). It replaces the LEAD chip.
- **A card's second line is the agent's status**: its status label, else the checklist item in
  progress, else the session title, else a state word (Working…, Waiting for you, Idle, Asleep).
- **Team members are one compact row** (name, model badge, status) under their lead.
- **Agents keep their status current.** Every agent is now told to set its status label with
  `set_status` as its work changes, so the second line says what it is doing.
- **Smoother transcripts while an agent streams**: unchanged rows, the composer and the scrubber no
  longer re-render on every event.

### Fixed

- Selecting a team member no longer turns the team card's background to the selection colour.
- Typing a digit into a question's *Other* field no longer picks the option with that number.

## [4.1.1] - 2026-11-03

### Fixed

- **Much lower CPU while the sessions list or a working session is visible.** Agent faces, spinners,
  the working shimmer and the attention pulses now step at about 12 frames a second on one shared
  clock, instead of making VS Code redraw at the display's full refresh rate (120 Hz on ProMotion
  Macs). With the list open, VS Code went from about 80% CPU to about 35% in our measurement, most of
  it the GPU process. Motion looks slightly steppier; nothing else changes.

## [4.1.0] - 2026-10-30

### Added

- **Agent faces.** Agents are drawn as animated robots that move with the session's state (working,
  waiting, done), with the context fill on the card in place of the ring. *Change avatar* opens a
  per-part editor. Existing agents get a face rolled from their old seed; reroll any you want changed.
- **Right-click a session card** for VS Code's own context menu with the card's actions; *More
  Actions...* keeps the QuickPick for the recovery items.
- **Thinking toggle in the status bar** (`$(thinking)`, dimmed when hidden; remove it with
  `workerdeck.statusBar.thinking`). It applies live, without reloading the open transcripts.

### Changed

- **Session cards fold their step rows.** Sub-agents, tasks, background jobs and shells show as small
  chips (icon and count) at the end of a card's second line; click one to expand that kind's rows on
  that card. The choice is remembered per card.
- **Every card names its exact model** (`claude-opus-5-5`, not `Opus`). A session created without a
  model now gets the profile's default instead of leaving the choice to the engine.
- Cards are 48 px with the face inset 4 px on every side; no activity time and no menu button.
- Opening a session is much faster: the replay is thinner and folds in one render.

### Fixed

- **A `$` command's output survives a busy gateway.** On Linux, output still in the terminal when a
  shell exited could be lost (records stopped at 4095 bytes, or showed nothing) if the gateway was
  busy at that moment.
- A session's new conversation is announced only once it accepts commands, so acting on it at once
  (or on a typed `/clear`'s acknowledgement) is no longer refused with "a new conversation is
  starting".
- A shell's text view no longer shows a broken character where its output reached the size cap.
- Cmd+C in the transcript copies the selection instead of an empty string.
- Host actions (kill shell, sleep, rename...) and the MCP section no longer fail with 409 "must name
  its conversation".
- A message sent while a turn is running is confirmed when the turn answers it, and a typed `/clear`
  no longer waits forever.
- The first open of a dormant session no longer streams its history in visibly.

## [4.0.0] - 2026-10-22

Needs a 4.0.0 gateway (protocol 2). A 3.x gateway shows the version mismatch banner.

### Changed

- **One session, many conversations.** Agents and sessions are one record with a stable id. "New
  conversation" (one entry in every card's menu, replacing Clear context) starts conversation n+1 in
  the same panel; the previous one is archived read-only.
- **Conversations...** is available on every session, named or not. A past conversation opens in a
  read-only tab "<name> · conversation n" that survives a window reload; Go to current returns to the
  live one.
- **Unanswered input is never dropped silently.** A new conversation over input the agent has not
  answered asks first ("Discard and start"); a prompt the gateway could not confirm offers Send again
  and Dismiss.
- **Start recovery for every session**: Retry start when a new conversation fails to come up.
- **Unread counts survive a new conversation**, and the catch-up bar starts fresh in each one.

### Removed

- The follow/supersede machine: panels are keyed by session address, so a new conversation never
  moves a tab to another id.

## [3.15.0] - 2026-10-20

### Added

- **Agent Files.** A view in the Explorer that shows the open session's folder, local or on a
  remote gateway, drawn like the Explorer itself: file icon theme, git and problem colours, compact
  folders, sticky scroll, `files.exclude`, inline rename and new file/folder, drag and drop,
  cut/copy/paste, delete (to the Trash when local). Shortcuts are `workerdeck.files.*` keybindings; bind your own
  with the `workerdeck.filesFocus` context key.
- **Edit settings and Edit brief** in an agent's card menu: its settings (project, profile, model,
  permission mode, instruction scope, sleep) open as a JSON file with completion, its brief as
  markdown, and saving sends the change to the gateway. Remove a key to reset it.
- **Fold and reorder groups** in the Sessions view: click a state, engine or project heading to fold
  it, drag it to move it; *Reset group order* in the filter menu. Project headings keep their case
  and show the gateway as a badge.
- **Instruction scope** for agents: `"instructionScope": "cwd"` loads instruction files only from the
  agent's own folder, for team members working in a monorepo sub-folder.

### Fixed

- An agent created idle no longer disappears from every list after a gateway restart.
- Claude sessions on a profile with its own config folder load the project's AGENTS.md again.

## [3.6.1] - 2026-10-06

### Added

- **Status line.** Every session shows a short status under its name, like a chat status. Agents
  set it with the new `set_status` tool; set or clear it yourself with *Set status* in the card menu.
  It stays until changed and clears when the conversation resets.
- **Change avatar.** *Change avatar* in an agent's card menu offers candidates to pick from, and an
  agent can give itself a new one with `change_avatar`. New avatars come from three art packs:
  monkeys, dogs and toads.
- **Cards that need you turn orange**: an approval or question waiting, on the card itself or on a
  lead whose team member is waiting.
- **Custom groups** get a colour badge, or an image you choose from disk, and keep the case you type.

### Changed

- An agent card shows the model first, then the status; the time sits dimmed beside the name.
- Less space between groups.

### Fixed

- An agent card no longer repeats its name on the second line.

## [3.5.0] - 2026-10-06

### Added

- **Agents and teams.** *New Agent* (the person icon in the Sessions title) starts a named,
  long-lived agent with an avatar and a standing brief; *Make agent* turns a session into one.
  Agents keep their identity across restarts, and *New conversation* starts them fresh.
- **Teams.** Drag an agent onto another to join its team (or use *Add to team* in the card menu);
  drag a member out to leave. Members sit under their lead, and a folded team shows its members'
  avatars and status on the lead's line. One level deep: a lead cannot join another team.
- An agent's editor tab shows its avatar, and a member's tab names its team.
- **`workerdeck.host.agentSleepAfterMinutes`** (default 15, 0 never) puts idle agents to sleep.
- `#` mentions find agents by their name.

## [3.4.0] - 2026-10-06

### Added

- **Reasoning effort.** The status bar shows the session's effort level; click it (or run *Select
  Reasoning Effort*, or type `/effort`) to change it. `workerdeck.host.effortDefaults` sets a
  default per model.
- **Sleep.** *Sleep Session* stops an idle session's engine to free its memory; the next message
  wakes it with its history intact. `workerdeck.host.engineSleepAfterMinutes` puts unwatched idle
  sessions to sleep on their own (0, the default, never does).
- **Agents can reset their own context** between turns with a reason you see in the transcript,
  rate limited. Governed by `workerdeck.host.agentContextReset`.
- **Live tool rows.** A running command shows its elapsed time and the tail of its output. On
  claude, a running Bash call or sub-agent can be moved to the background, and after five seconds
  the composer offers ⌥↵ to send a message now and background the command.
- **`#` mentions across gateways** in the composer, when a relay is running.
- **`workerdeck.host.name`** names the integrated gateway; group headers show gateway and project
  apart.
- Every agent can call `session_info` to read its own context use, cost and rate limits.

### Fixed

- Hover actions on a transcript row stay reachable.
- A peer message no longer shows as raw XML after a session is resumed.

## [3.3.0] - 2026-09-29

### Added

- **Custom session groups.** Group the sidebar by *Custom*, add groups with *New group*, drag
  sessions between them, drag a heading to reorder, double-click to rename. They are kept per
  client, in the extension's own storage.
- **A `+` on every project heading** starts a new session on that gateway, in that project's
  folder, skipping the folder step.
- **Agents on your other gateways.** With a `workerdeck relay` running, sessions on other gateways
  appear to your agents' peer tools as `gateway:session`, and a message from one shows its sender
  as `Name@gateway`.

### Changed

- **Grouping by gateway merged into grouping by project.** Project groups were always per gateway;
  with more than one gateway a heading now reads `mac-mini WorkerDeck`. A stored gateway grouping
  opens as project grouping.

## [3.2.0] - 2026-09-29

### Added

- **Sonnet 5.5** is the model behind `sonnet`, and Sonnet 5 stays selectable beside it.
- **GPT-6 Sol and GPT-6 Luna** for codex sessions. GPT-5.2, which codex no longer offers, is gone
  from the picker.
- **Every older Claude model the CLI offers** (down to Opus 4.6 and Sonnet 4.6) is in the model
  picker before a session starts, not only after.

### Changed

- **The Claude model picker reads the CLI's own names and descriptions**, and its values follow
  the CLI's current aliases (`opus` rather than `opus[1m]`).
- **Cost estimates price Sonnet 5.5, GPT-6 Sol and GPT-6 Luna** at their list rates.

### Fixed

- **Haiku no longer offers an effort setting** it does not support.

## [3.1.0] - 2026-09-27

### Changed

- **`workerdeck.newSession.permissionMode` is read from user settings only.** A workspace's
  `.vscode/settings.json` can no longer pick a mode such as `bypassPermissions` for you.
- **The Sessions sidebar is the same list as the dashboard's**, built on the shared session
  browser: selection, cmd/alt-click, rename, grouping and empty states now behave identically in
  both.
- **Remote markdown images are click-to-load**, and the webview's image sources are narrowed to
  the extension itself and gateways on loopback.
- **Agents and shells no longer see `WORKERDECK_AUTH_KEY`**: the gateway strips its own key from
  every engine child and shell it starts.

### Fixed

- **A sleeping session can be renamed** without waking it; renaming one used to fail.
- **A woken session keeps its generated title.** A session saved before its title arrived could
  come back named after its truncated first prompt, for good.

## [3.0.1] - 2026-09-25

### Added

- **Images open in a viewer.** A picture a tool returned, an image codex generated or viewed, an
  image you attached, and a markdown image in the agent's reply all draw inline and open a viewer
  over the panel: fit and 1:1, zoom, pinch and ctrl-wheel zoom around the cursor, drag to pan,
  download, and `Esc` to leave. A markdown image may point at a file on the host
  (`![shot](/abs/path.png)`); it loads through the gateway's host-file routes.
- **The agent can use shells.** With `workerdeck.host.shellAgentWrite` it can start, type into and
  kill shells of its own, each keystroke on a permission card, and ask to take over one of yours.
  Grant or revoke that from the shell's row, strip or card.
- **Settings in seven groups**, one `WorkerDeck: Open Settings` command, and a Restart Now offer
  when a setting that reaches the local server's command line changes.

### Changed

- **Row actions live under the row.** Bookmark, copy, shell and sub-agent actions show on hover in
  the blank line below each block; `workerdeck.actionStyle` adds labels beside the icons.

### Removed

- **`workerdeck.transcriptDensity`.** The compact density is gone from every client.

### Fixed

- Typing `$` after backspacing the composer empty enters shell mode again.

## [2.14.0] - 2026-09-23

### Added

- **Shell sessions.** A `$` command the agent runs is a tracked PTY with a record of its own: it
  gets a row on the session card that outlives a `/clear`, a drill-in that replays what came
  before and streams what comes after, and a kill that reaches the whole process tree rather than
  the leader's group alone.

### Fixed

- **A file link to a gateway on this machine opens as a real file.** Only a loopback URL used to
  count as local, so a gateway bound to a LAN or tailnet name - the same Mac, reached by its own
  name - sent every transcript click through the read-only `workerdeck://` mount: a second editor
  for a file the explorer already had open, no Reveal in Finder, no git gutter. The gateway now
  reports an opaque machine fingerprint and the extension compares it with its own, so locality is
  a question about machines rather than about URLs. `Open Session Project Folder` follows the same
  test. A genuinely remote gateway is unchanged.

## [2.12.0] - 2026-09-21

### Changed

- The sub-agent visibility control is a **menu**, not an icon-only cycling button: three labelled
  options with the current one ticked, in the dashboard's labels and order. Three stops is one
  more than a single glyph can report.

### Fixed

- The three sub-agent menu items set the state they name. As a cycling button each command set the
  *next* state, which is right for a button and backwards as a menu - `Hide Completed` was setting
  `Show All`.
- Sessions refresh moved off the title bar and into the overflow.

## [2.10.0] - 2026-09-20

### Added

- Sessions open in **editor tabs** beside the Agent panel: Cmd+click (Ctrl on Windows and
  Linux) a session for a tab in the active column, Option/Alt+click for one to the side. A
  session lives in one surface at a time - opening a tab moves it out of the panel, which shows
  a short info state with a Focus button until the next click; closing the tab hands it back. A
  plain click on a session that has a tab reveals the tab. `Open in Editor Area` (panel title)
  and `Move to Panel` (editor title) switch a session between the two, and both rows sit in the
  session card's `⋯` menu. Tabs survive a window reload, carry the session title and a state
  dot, and the card shows a glyph while its session is in a tab.

### Changed

- The status bar, the secondary-sidebar views, the model and mode pickers, `Use Skill` and
  `Open Session Project Folder` follow the **focused** surface (the last tab or panel you clicked
  into), not only the bottom panel.
- Session cost is priced client-side for every engine (`@workerdeck/protocol`'s rate table), and
  the total survives a park, a dormant wake and a context clear instead of reading `$0.00` after
  a reattach.
- Picking a codex skill inserts codex's own `$name` mention, which the runner expands itself.

## [2.7.1] - 2026-09-16

First release published by CI rather than by hand. No behaviour change - 2.7.0 was uploaded
through the Marketplace's own web form to see the listing before it became automatic, and this
release exercises the tag-driven path that takes over from here.

### Changed

- Dependency refresh across the workspace it is built from (astro, oxlint, oxfmt, and `zod`
  unified on 4 - the extension bundles `@workerdeck/client`, `protocol` and `ui`, so their
  resolutions are its own).

## [2.7.0] - 2026-09-16

First Marketplace release. The extension has shipped as a side-loadable `.vsix` since 0.10.0; this
is the same extension, listed.

### Added

- **Sessions in the bottom panel**, beside Terminal - the real `SessionPanel` on a real client, so
  the streaming transcript, approvals, the composer (attachments, `/` and `@` completion) and the
  model and permission switches all behave as they do in the dashboard.
- **Gateways, Sessions and Profiles views** in the secondary sidebar, created and edited through
  native multi-step inputs rather than a settings file.
- **Host Mode** - the extension supervises a `workerdeck` gateway for you: adopt-or-spawn on the
  port, guard-backed stop and restart, and a tailed Output channel that follows an adopted server
  too.
- **Remote projects as a virtual workspace.** A session on a remote gateway mounts its project at
  `workerdeck://<hostId>/<path>`: reads and lists over the gateway's filesystem routes, and
  hash-guarded conditional writes, so a write that the agent beat you to fails loudly instead of
  overwriting silently.
- **A status-bar badge** reading `X/Y` - gateways answering their probe over gateways configured -
  and the Host Mode action QuickPick behind it.
- **Skills, todos, plan approval and bookmarks**, at parity with the dashboard and the iOS client.

### Security

- The webview never reaches the network. Its client's `fetch` and `WebSocket` are `postMessage`
  shims executed by the extension host, which injects the gateway's bearer token there. Keys live
  in VS Code `SecretStorage`; the webview's CSP has no external `connect-src`, and the bridge
  refuses any URL that does not belong to a registered gateway, so it cannot be used as an open
  proxy.

Earlier history is in the repository's release ledger, `docs/RELEASING.md`.
