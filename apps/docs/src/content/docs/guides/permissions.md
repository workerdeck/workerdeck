---
title: Permissions
description: Pending approvals, optional deadlines, permission modes, tool allowlists, and AskUserQuestion policies.
order: 3
---

Permissions are the sharp edge: they are what makes it safe to point a session at a real
checkout.

## The pending-approval flow

The runner's `canUseTool` hook promotes each tool call not covered by the permission mode into a
**pending approval**: a `permission_requested` event carrying a `PermissionRequest` (tool name,
input, display title/description, optional `expiresAt`). The tool blocks until a client resolves
it - over the WebSocket (`permission_decision` command), over REST, or via the runner directly:

```ts
runner.subscribe((event) => {
  if (event.type === 'permission_requested') {
    runner.resolvePermission(event.request.id, { behavior: 'allow' })
  }
})
```

Resolution emits `permission_resolved` with `resolvedBy: 'client' | 'timeout' | 'policy'`.

Two rules to know:

- **No deadline by default.** An unresolved request - a permission card or an AskUserQuestion -
  waits as long as the session lives. Give it a deadline gateway-wide with `approvalTimeoutMs` on
  `createWorkerServer` (CLI: `--approval-timeout 5m`), after which it is denied with
  `resolvedBy: 'timeout'`. A session overrides it per request with `approvalTimeoutMs` on
  `CreateSessionRequest`; `null` (or `0`) there means "never expire" even when the gateway sets one.
- **Allowing must echo the tool input.** The SDK's `PermissionResult` requires `updatedInput` to
  be a record on allow - the runner echoes the original input back for an unmodified allow. A
  client may instead pass a modified `updatedInput` to run the tool with edited arguments.

Denials can carry a `message` (reason surfaced to the model) and `interrupt: true` to also stop
the running turn.

## Permission modes

`permissionMode` on `CreateSessionRequest` (changeable live via the `set_permission_mode`
command): `default`, `acceptEdits`, `bypassPermissions`, `plan`, `dontAsk`, `auto`. Hosts choose
per session - `dontAsk` for unattended runs of trusted, allowlisted-tool skills vs interactive
approval for anything touching state.

Two modes have extra conditions the CLI enforces:

- **`bypassPermissions`** can only be *switched on mid-session* if the CLI was spawned with the
  capability: set `allowDangerouslySkipPermissions: true` on `CreateSessionRequest` (implied
  when the session already starts in `bypassPermissions`). Without it the CLI rejects the
  switch - the server relays that as a `protocol_error` frame, which `useClaudeSession`
  surfaces via `onProtocolError` (the styled `SessionPanel` toasts it). This applies to jobs
  too: the dashboard's schedule form has an opt-in for it, off by default for unattended runs.
  Servers can forbid all of it with `disableBypassPermissions` on `createWorkerServer`:
  explicit bypass-mode requests get a 403, and the pre-authorization capability is silently
  stripped (so UIs that request it by default keep working - the later switch attempt then
  fails with the CLI's own visible error). `disableBypassPermissions: 'sessions'` does the same
  for every session but still lets an operator submit a **job** in `bypassPermissions`; while
  such a job runs, nobody can type into it and no peer can message it.
- **`auto`** (a model classifier approves/denies) is gated CLI-side: it needs a supporting
  model and plan, and can be disabled via the config dir's settings
  (`permissions.disableAutoMode`). When the gate denies, the CLI falls back to `default` or
  rejects the switch - again surfaced as a `protocol_error`.

## Tool allowlists and cwd clamping

Sessions can be constrained with `allowedTools` / `disallowedTools` on `CreateSessionRequest`
(`allowedTools` auto-approves the named tools, `disallowedTools` removes them). How far an engine
honours them is `EngineCapabilities.toolFilters`: every name on claude, only MCP tool names
(`mcp__<server>__<tool>`, or `mcp__<server>` for the whole server) on codex, none on a provider
profile; the gateway refuses what the engine cannot honour rather than ignoring it. The server clamps where sessions may run with `allowedCwdRoots`. Use `buildRunnerConfig` on
the server to enforce policy regardless of what clients request - see
[Embedding the UI](/workerdeck/docs/guides/embedding/).

## The REST resolve endpoint

`POST /v1/sessions/:id/permissions/:requestId` is the REST counterpart of the WS
`permission_decision` command, for controllers without a socket (e.g. answering a job's question
from a webhook consumer):

```json
{ "behavior": "allow", "updatedInput": { } }
```

or

```json
{ "behavior": "deny", "message": "not this file", "interrupt": true }
```

404 means the request is unknown, already resolved, or expired.

## AskUserQuestion and questionBehavior

For decisions that can wait, agents can [park a question](/workerdeck/docs/guides/agents-and-teams/#parked-questions)
and continue the turn. Parked questions need no approval and are independent of `questionBehavior`.

The model's `AskUserQuestion` tool rides the same `canUseTool` path as any permission request.
Answers go back as an allow with `updatedInput.answers`: question text mapped to the chosen
option label(s), multi-select labels comma-joined - the shape the CLI's own UI uses. By the
tool's convention the first option of each question is the model's recommended choice.

`questionBehavior` on `CreateSessionRequest` policy-resolves it for unattended runs:

- **`'ask'`** (default) - a pending permission like any other. Interactive UIs render the
  question form; under the [job queue](/workerdeck/docs/guides/job-queue/), webhooks carry
  the full request on `job_progress` so a remote controller can answer over the REST resolve
  endpoint.
- **`'auto'`** - resolved immediately with each question's first (recommended) option.
- **`'deny'`** - the tool is refused with guidance to decide autonomously.
