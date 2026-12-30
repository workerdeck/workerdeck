---
title: Agents and teams
description: Long-lived, named agents with an avatar, grouped into one-level teams.
order: 14
---

An **agent** is a session with a name. Every session keeps one id for its whole life; an agent
adds an identity to that session: a name, an avatar and its team, kept by the gateway in `<state-dir>/agents.json`. An agent's id is its session's id.
The clients create agents only, and an agent keeps its name until it is deleted; plain unnamed
sessions come from the API, embedded hosts and job runs.

What a session runs is its current **conversation**. Compaction, sleep and a gateway restart all
keep it; *New conversation* starts a fresh one under the same id, identity and team (see
[Conversations](#conversations)).

## Create one

- **VS Code:** *New Project* (the `+` in the Agents title) creates a project only: gateway, folder, and a
  name when the folder holds no project yet. Its heading shows at once, with no agents; the heading's `+`
  adds an agent, and an empty heading's remove button takes it off the list (the folder is untouched).
- **Dashboard:** the same split: the folder-plus button opens New project (gateway, folder, a project name
  (empty uses the folder name) and icon), and a project heading's `+` opens New agent with the folder fixed
  (name, model, an optional first prompt). The agent name is required; the avatar is rolled for you. A
  project name or icon is written to the folder's `.workerdeck.json`, and only when the folder has none.
- **Change one later:** in VS Code, *Edit settings* in the card's `⋯` menu opens the agent's
  settings as JSON (with completion); saving applies them.
  Over REST, `PATCH /v1/agents/:id` with `{ "config": { ... } }` merges keys, and `null` clears one.
- **REST:** `POST /v1/agents` with `{ name, config: { cwd, model, ... }, prompt }`, or
  `POST /v1/sessions` with an `agent: { name }` block. An existing unnamed session cannot
  become an agent, and an agent keeps its name until it is deleted. The `/agents` routes are
  operator-only.

Every agent's host instructions open with its name, so it knows who it is in every session it runs.
Standing guidance belongs in the project's `AGENTS.md` / `CLAUDE.md` (see the instruction scope below).

## Conversations

*New conversation* on a card (idle sessions only, named or not) starts a clean conversation: same
card, same place in the list, an empty transcript. Previous chat context is not carried over. An
agent can do the same itself with the `context_reset` tool, which runs once its turn ends, and a
typed `/clear` does the same cut. If the session still has messages it has not answered, *New
conversation* asks first: the dialog says how many, warns when some may come from peer agents, and
discards them only when you confirm. A typed `/clear` in that state is refused with a message
instead; use *New conversation* to decide.

The old conversation becomes a history entry of the same session: it stays readable, read-only,
under *Conversations* on the agent (card menu on the dashboard and in VS Code, a long-press on the
phones). Its history comes from the engine's own session store, so it follows that engine's
retention: a transcript Claude Code or Codex has since pruned shows as unavailable. The session
keeps its id, so a view that shows an agent stays on it.

*Delete agent...* retires the agent and releases its team members. Its conversations stay
readable under *Past agents*. Closing a session that is not named keeps its conversations readable
too. Over REST: `POST /v1/sessions/:id/conversations` (New conversation, for any session),
`GET /v1/sessions/:id/conversations`, `GET /v1/agents?retired=1`, `DELETE /v1/agents/:id`. An
agent's id is its session id, so the session routes serve agents too. Each call that starts a conversation or retires an agent carries `expectedGeneration`, the
conversation you were looking at, and is refused (409) if the session has moved on since.

## Teams

A team is a lead and the agents that name it as their lead, **one level deep**: a lead cannot join
another team, and nobody can join a member. Drag a card onto another agent to join its team, drop
it between members to place it, and drag a member out to leave; the card menus offer the same
moves. The list shows members that need you under their lead. Each card shows the first reason
that applies, checking *Approval*, *Failed*, *Question* and *Blocked* in order. A parked question can
need your attention while the agent keeps working. *Blocked* means the agent set `waitingOn: "human"`
with `set_status`. Your next message clears that flag. The *Needs attention* filter and group use the
same rule for lone agents too. The list also keeps running, selected and pinned members visible.
Expand the team to see everyone.

The lead's own panel lists the same members in a strip above its transcript: name, reason and what
it is about (pending approvals, a failure, open questions or a blocking status). Click a
name to open that member. A member whose new conversation failed to start gets a *Retry* button.
A row leaves the strip as soon as its reason clears.

Teams also scope peer messaging: a member reaches only its lead and teammates, and nobody outside
the team reaches a member. Inside one gateway every top-level session reaches every other. Teams
can also span [paired gateways](/workerdeck/docs/guides/paired-gateways/).
In the composer, `#` finds an agent by its name.

### Leads create their own members

A lead (an agent with no lead of its own) can create members itself with the `agent_create` tool:
a name, a first prompt, and optionally a folder, profile, model, effort and permission mode.
Anything it leaves out comes from the lead's own session; the profile decides the engine. Every
create shows you a card with the resolved settings first, and nothing starts until someone with
operator access allows it. Allowing it on a shared gateway is how you decide which account the
member runs on.

To pick a profile and model, a lead calls `profiles_list`: every profile on the gateway with its
engine, availability, default model and the exact model ids it offers. `agent_create` and
`agent_update` refuse an unknown profile, or a model the profile does not offer, before any card,
and the refusal names what is valid. A Claude profile's models are checked only once its account has
reported its own list, since that list includes models the built-in one does not.

`temporary: true` creates a member for one task. Its card carries a *temp* chip. When it is done
it calls `agent_done` with a summary, its commits and any open items: the lead gets that handoff as
a message, and the member retires, with the handoff kept under *Past agents*. *Keep agent* on its
card makes it a permanent member. Deleting a lead deletes its temporary members along with it.

A lead can also change itself and its own members with `agent_update`, and shrink its team with
`agent_remove`; neither reaches another lead, another team or an agent of no team. A new name, a
new avatar and *keep* (a temporary member becomes permanent) apply at once. The folder, profile,
model, effort and permission mode show you a card first, each setting as before and after, and
apply at that agent's next conversation, exactly like editing them yourself; when a call mixes the
two, nothing applies until you answer, and nothing at all on a decline. `agent_remove` either
releases a member (it leaves the team and stays as an agent of its own) or retires it, with no
card, since the lead only ever makes its own team smaller.

### One repository, one persona per folder

Claude Code and Codex both read instruction files from the session's folder **and every folder
above it**, so a member working in `packages/db` also loads the root `AGENTS.md`, often the lead's
persona. Set `config.instructionScope: "cwd"` on a member (or *Loads instruction files from its
project folder only* in New agent, or `PATCH /v1/agents/:id` with `{ "config": { "instructionScope": "cwd" } }`)
and its sessions load only the files in its own folder and below: no `AGENTS.md`, `CLAUDE.md`,
`CLAUDE.local.md`, `.claude/CLAUDE.md`, `.claude/AGENTS.md` or `.claude/rules/` from the folders
above. Your own `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md` still load. The default,
`"ancestors"`, is the engines' own behaviour. A recommended layout: the lead persona in the root
`AGENTS.md`, one persona per member folder, and anything every member needs in each member's
file. The change applies from the agent's next session start or wake. Claude Code does
not follow an `@`-import that points outside the session's folder (for example
`@../../docs/CONVENTIONS.md`) unless you approve it, with or without this setting, and Codex
does not follow imports at all, so keep shared text inside each member's folder.

## Status

Every session, agent or not, has a short status. On an agent card it sits after the name and
the model badge; with no status set, the card shows the checklist item in progress, else the
session title, else the agent's state ("Idle", "Working…"), slightly dimmer. The agent sets it with
the `set_status` tool (`text`: Verb Noun, at most three words, no emoji, like "Running Tests" or "Needs API
Key"; anything else is refused so the agent tries again; an empty text clears it), and you can set or
clear it from the card menu or with `PATCH /v1/sessions/:id` `{ "statusLabel": { "text": "..." } }`.
It stays until changed and clears when the conversation resets. Every agent is told to keep it
current (set it when starting a task, when blocked or waiting, and when done); add your own rules
in `AGENTS.md` if you want more.

## Parked questions

An agent can ask which export format you prefer and keep writing tests while you decide. It calls
`question_ask` to park the decision on its own session. If it cannot continue without an answer,
it can use a blocking question instead.

In the dashboard or VS Code, open the agent to see its card. Choose an option, type your own answer
or add a note. A card can group up to four questions. Use **Next** or the tabs to review them,
answer or **Skip** each one, then submit the whole card. The arrows switch between open cards.
The buttons stay pinned under the card while long questions scroll. In a wide panel the card opens
in a column beside the transcript; drag its edge (or focus it and use the arrow keys) to resize it.
In the iOS and Android app, cards open in a bottom sheet; swipe it down to come back later.

**Minimize** or press **Esc** to come back later. Click the amber button above the message box (for
example, **? 2 questions**) to reopen the cards; in VS Code the window status bar shows the same count. The number counts cards, so four questions together count
as one. An approval takes priority and temporarily hides the parked card.

Your answer wakes a dormant agent and arrives as a message with the original question.
Open cards survive a context reset or a new conversation. The agent and its teammates can use
`question_list` to review decisions, `question_update` to edit an open card or `question_withdraw`
to close it with a reason (an answered card is already closed, so withdrawing it is a no-op). If a teammate edits a card, review the updated questions before submitting.
If a teammate withdraws it, the agent receives the reason.

## Goals

A goal is a condition the agent keeps working toward, turn after turn, until it holds: "all tests in
`packages/core` pass". Set one from the card or session menu on any client (*Set goal…*; Codex sessions also take a token
budget), with `POST /v1/sessions/:id/goal` `{ "text": "..." }`, or let the agent set its own with the
`goal_set` tool (a lead can set one on its members). Claude checks the goal at the end of every turn
and keeps going while it is not met; Codex runs goal turns by itself until the goal is met, the budget
runs out, or you pause it (*Pause goal* / *Resume goal*, Codex only). *Clear goal* drops it; Stop
interrupts the turn and pauses a Codex goal.

The transcript shows a line for each step (set, not met yet with the reason, met, failed, paused,
cleared), the card shows the goal under the name when no status is set, and Session info lists its
state, checks, last reason and token use. A goal you set is yours: an agent can change it only once it
is met or failed. An active Codex goal keeps the engine awake, so the session does not sleep while
idle until the goal is paused or cleared.

## MCP servers that were down

An engine dials its MCP servers once, when it starts; one that was not running then stays failed.
On Claude sessions WorkerDeck reconnects every failed server when the next message reaches a running
engine (at most once a minute), and the agent has an `mcp_reconnect` tool for doing it itself: no
argument reconnects every failed server, `server` reconnects that one. Servers waiting for sign-in
or switched off are left alone. A sleeping engine needs neither: it dials everything again on wake.

A server that was added or changed after the engine started (`claude mcp add`, an edited
`.mcp.json`) needs the engine to read its configuration again. The agent calls `mcp_reload`; when
its turn ends the engine restarts on the same conversation (the card never shows it asleep), and
the new server's tools are there from the next message.

Codex sessions have `mcp_reload` only, and it works in place: the engine re-reads its MCP
configuration mid-turn, which both adopts a new server and brings back one that was down, so the
agent can use it on its very next step.

A Claude server that reads `needs-auth` has a **Sign in** button in the MCP servers view. It runs
Claude Code's own sign-in for that server on the gateway and shows its link; once you sign in, the
CLI stores the token and the server connects. If your browser is on a different machine than the
gateway, its last page fails to load: paste that page's address into the view and the CLI finishes
from there. **Sign out** clears the stored token. WorkerDeck never sees the token.

## Sleep

An idle agent's engine sleeps after 15 minutes by default, freeing its memory; the next message
wakes it with its history. Set the gateway default with `--agent-sleep-after 30m` (`never` or `0`
turns it off), the VS Code setting `workerdeck.host.agentSleepAfterMinutes`, or per agent
(`config.sleepAfterMs`).

## Auto-compact

A long conversation fills the model's window. Claude Code and Codex can then compact it: they replace
the older part with a summary. `config.autoCompact` decides that per agent, in New agent on the
dashboard, in the agent's settings file in VS Code, or with `PATCH /v1/agents/:id`:

- **absent**: the profile's own setting. Claude Code's default is on.
- **`"on"`**: the agent compacts by itself.
- **`"off"`**: Claude never compacts by itself. Codex cannot turn it off, so it compacts as late as the
  model allows, at about 785k tokens instead of 245k. OpenAI bills requests above 272k input tokens at a
  higher rate.

A change applies to the running conversation, on Codex from its next message. The agent's row in the list
shows how full the window is, and a faint track that ends where the agent compacts.

## Avatars

Every agent is a paper-folded animal: one of 13, from fox to ram, in one of 12 colours. The gateway
picks both for a new agent and avoids an animal or colour that another agent in the same project
already has, as long as some are left.

The symbol on its face shows what the agent is doing: thinking, reading, writing or running a
command. It shows an exclamation mark with an amber outline when it needs you, and it sleeps when
its engine does.

*Change avatar* in a card's menu lets you pick the animal and the colour, or reroll both. An agent
can change its own with the `change_avatar` tool, for example `{ animal: "owl", color: "teal" }`.

## Context use

From 20% context use, a soft strip fills the agent's row from the left. It turns amber at 30% as a
first caution and coral at 50%, when it is time to wrap up. The exact percentage is in the tooltip.
