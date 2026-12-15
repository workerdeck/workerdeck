# WorkerDeck

Web-controlled Agent SDK session runner: embed, watch, and control a close-to-real Claude Code
session from a host app; a second, model-agnostic engine runs any AI SDK provider on the same
protocol.

**This file is a dispatcher, not a manual.** It stays under 200 lines (target ~100). Anything
longer than a line or two belongs in `docs/` - never `_docs/`, which is gitignored. Read the
doc for whatever you are about to touch:

- `docs/GOTCHAS.md` - **the invariants that bite.** Skim the headings for whatever you're about
  to touch: engine, permission, parking, bridge, packaging.
- `docs/PACKAGES.md` - **per-package rules you cannot infer from the types.** One `##` section
  per package. Read the section for the package you're changing before you change it.
- `docs/CLIENTS.md` - the VS Code extension, `apps/embedded` (the reference embedding) and the
  iOS app; same shape, one `##` section each.
- `docs/WORKTREES.md` - project identity, worktree inventory, setup, sharing and safe archive.
- `docs/ARCHITECTURE.md` - package map, dependency rule, session/job/dormancy lifecycles.
- `docs/DEVELOPMENT.md` - tooling (pnpm/turbo/tsgo/oxlint/oxfmt, the `@workerdeck/source`
  condition), and what each package's tests actually cover.
- `docs/CODE-STYLE.md` - the code style rules and what enforces each (oxfmt, oxlint, convention).
  **Read it before writing code, every time, not only when style is the topic**: the rest of this
  list is per-topic; this one applies to every edit. Its § Prose carries the one rule that binds
  every file in the repo, prose and code alike: **no em or en dashes, anywhere**, enforced over
  changed files by `pnpm lint:changed`. Its § Comments is the rule most often broken
  by pattern-matching on neighbouring code, because the tree still carries pre-rule drift:
  **avoid comments entirely, and prefer `//` over `/**`.** If the dash ban fires, run
  **`pnpm fix:dashes`** (`--all` for the whole tree); never hand-punctuate a backlog.
- `docs/RELEASING.md` - the wrapup checklist, the publish flow, and the release ledger.
- `CONTRIBUTING.md` §Out of scope - non-goals (don't relitigate): serverless hosting, multi-tenant
  SaaS, claude.ai auth. There is no roadmap doc; what's next lives in `_docs/`.

## Package map

Detail for every one of these is in `docs/PACKAGES.md` / `docs/CLIENTS.md`.

| Package | What it is |
| --- | --- |
| `packages/protocol` | Wire types **and the few rules both sides must agree on** (`transcriptActivity`, `transcriptProse`, `transcriptContent`, `replayCoalesceKey`, `logCoalesceKey`, `snapshotRetains`, `replayRetains`, result truncation, image refs, tool titles, `teamReaches`, `SessionAddress`, the cut's wire and `worktrees.ts`; the sessions-list, unread and usage view models). Dependency-free, browser-safe. Breaking → bump `PROTOCOL_VERSION` (currently **1**: reset in 5.0, before the official launch; **locked**, so every breaking change costs a bump and a mismatch banner). |
| `packages/core` | The engines, shipped as adapters: `SessionRunner` (Claude SDK), `CodexRunner` (codex app-server), `AiSdkRunner` (provider), `AcpRunner` (`agy acp`, Gemini). No transport. |
| `packages/sandbox` | Untrusted-code boundary: QuickJS-NG WASM guest, map VFS, by-value host bridge. Leaf. |
| `packages/queue` | `JobQueue` + `QueueAdapter`. `claimNext` must stay atomic. |
| `packages/server` | HTTP + WS gateway, session registry, profiles, parking/dormancy, scope enforcement, host-filesystem routes. |
| `packages/client` | REST + WS client on platform `fetch`/`WebSocket`. Zero runtime deps. |
| `packages/react` | Headless: `useClaudeSession`, the pure transcript reducer, the replay hold, the companion hooks. |
| `packages/transcript` | Stateless transcript render model (`Transcript`, `TranscriptItem`, prompts, live status) plus pure adapters (`fromUIMessages`, `fromClaudeCode`). Dependency-free, browser-safe leaf. |
| `packages/ui` | Styled layer: `SessionPanel`, `SessionWorkspace`, `SessionItem` (the session card, one drawing for every client), the **terminal transcript theme**, the scrubber. Ships source styles; Storybook is its component catalog. |
| `packages/web` | The dashboard. Four sections and a dialog. Prebuilt static, zero runtime deps. |
| `packages/cli` | Published unscoped as **`workerdeck`**. Gateway + dashboard on one port. |
| `apps/vscode` | The VS Code extension. No webview draws its own header; no view has screens. |
| `apps/embedded` | The reference embedding - read it before designing another one. |
| `apps/ios` | Native iOS remote control (iOS 18+). `WorkerDeckKit/` hand-mirrors protocol, the transcript runs on the Rust core. |
| `apps/docs` | Astro site → Pages. Keep in sync with README. |
| `apps/android` | Android (Gradle, outside pnpm/turbo). `:core` wraps `crates/ffi`: snapshot decoders and the session thread, no logic; `:app` is the Compose app over it. |
| `apps/native` | The coming iOS + Android app in [Native Shell](https://nsh.dev) (nsh 0.9.0, pinned): TSX screens over `ext/wd-core`, an nshm crate wrapping `crates/core`; the transcript stays a native renderer (Swift on iOS, a Kotlin View on Android) wrapped as an nsh native component. Outside pnpm/turbo. Replaces `apps/ios` + `apps/android` when it reaches parity. |
| `crates/` | Rust core shared by the **native** clients only (iOS and Android): decode, reducer, planner, VT, and every piece of app logic both apps need (view models, controllers); Kotlin never mirrors Swift. Ports the Swift kit; TS stays the source of truth, checked by `pnpm fixtures:golden` goldens. Cargo, outside pnpm/turbo. |

**Dependency direction:** `protocol ← core ← queue ← server ← cli`,
`protocol ← client ← react ← ui ← web`, `sandbox` a leaf either side may use, `transcript` a leaf `ui` depends on. `crates/` depends on nothing in the TS tree and nothing TS loads it. The browser side
(client/react/ui/apps) must never import core/server, the Agent SDK, or any model SDK;
`client` must never devDep on `react` - that edge is the build-graph cycle turbo refuses.

## Working rules

- **Always `roam index --force` before reading roam's output.** ~4s on this repo; a stale index
  reports against a tree that no longer exists. This is a library monorepo, so `dead_exports` is
  not a defect count - public exports have no in-repo caller.
- `pnpm typecheck|test|build|lint|format`. In-package imports use explicit `.ts` extensions. Dev never
  builds. Releases go through **pnpm only**. Details in `docs/DEVELOPMENT.md`.
- **Develop against an isolated instance, not the everyday gateway.** `pnpm dev:isolated` (from a
  worktree) starts a throwaway VS Code whose Host Mode runs a gateway from that checkout on its own
  port and state dir; restart it freely. `docs/DEVELOPMENT.md` §Isolated instance.
- **Restarts of the everyday gateway are Tobias's, always manual.** A restart kills every turn in
  flight and every shell; dormancy brings sessions back idle. When a change needs one, tell him;
  he pauses the fleet first. `docs/DEVELOPMENT.md` §Safe restarts across the fleet.
- **Agents build Rust only through `scripts/locked <you> <command...>`** (cargo and every compiling `nsh`
  command); a rustc wrapper refuses the rest. Native work shares one checkout, folders per member.
  `docs/DEVELOPMENT.md` § Native build lock.
- **Read `pnpm lint`'s warnings; never grep it for `error`.** `wd/max-comment-lines` reports as a
  warning by design, so an error-only filter reports clean while it fires. `pnpm lint:changed`
  escalates the two comment rules to failures on changed files only, and a `PostToolUse` hook
  (`.claude/settings.json`) runs it after every edit. It also scans changed files of **every** text
  type, not just the ones oxlint parses, for em and en dashes, which are banned repo-wide.
- **Never `git push --tags`** - push the one tag by name. A local-only tag from an old cycle will
  publish itself and move every `latest` backwards; `docs/RELEASING.md` has the incident.
- Real-SDK smokes cost tokens and never run in `pnpm test`, but permission-path,
  CLI-control-request and codex process-contract changes need one. See `docs/DEVELOPMENT.md`.
- **Context health.** The lead wraps up (`/dev:wrapup`, notes in `_docs/NEXT-SESSION.md`) before ~350k
  tokens and may then `context_reset` itself onto the notes. It checks every member's absolute
  `contextUsage.totalTokens` (`peers_list`) at each report and at least every half hour, and checkpoints members
  at natural breaks: Claude 250k (hard cap 600k), Gemini 200k (500k), Codex 70% of its window.
  `docs/DEVELOPMENT.md` § Context health.
- Docs conventions: `docs/` and `_docs/` are `UPPER-CASE-DASH.md`. `_docs/` is **gitignored**, so
  harvest anything worth keeping out of it before deleting.

## Wrapup

Full checklist and the release ledger in `docs/RELEASING.md`. The short form:

- check: `pnpm lint` + `pnpm typecheck` - test: `pnpm test`
- push: yes - branch `master`, repo is public, every push deploys the docs site.
- version_bump + publish: yes, npm `@workerdeck` org, always through pnpm; push a `v<x.y.z>` tag
  and CI publishes under trusted publishing. Gatekeeper audit first.
- **`package.json` is not the release record** - npm and the *pushed* tags are. Check all three,
  and use `git tag --sort=v:refname` (plain `git tag` sorts lexically).
- **After publishing, a package missing from the registry is staged, not lost.** npm holds a new
  version for minutes; a 404 or an `ETARGET` install against a green publish log is expected. Wait,
  never re-run the workflow on that evidence, and clear `~/.npm` last. `docs/RELEASING.md` has both
  incidents.
- co_authored_by: no. frontend_smoke: no (manual).
- **`AGENTS.md` must stay under 200 lines.** If a change wants to add narrative here, it belongs
  in the matching `docs/` file and gets at most a pointer here.
- docs: keep root `AGENTS.md` + `README.md` + `docs/` + `apps/docs` in sync.

## Auth red lines (non-negotiable)

WorkerDeck implements NO model-provider OAuth of its own: credentials are resolved by the official
SDK/CLI. Never add - and reject any PR that adds - hand-rolled OAuth/PKCE against a provider,
refresh-token custody, hand-written CLI credential files, Claude Code client-identity spoofing,
or multi-account pooling / rate-limit circumvention. **One sanctioned broker (2026-10-08):** on an
explicit user action the gateway may run the official `claude setup-token` in a PTY, show its
URL, pass the pasted code, and keep the printed token for that profile only (0600 file, injected
as `CLAUDE_CODE_OAUTH_TOKEN`, never in a response or log). Detail and the rules in the auth guide
and `docs/GOTCHAS.md` § Profile accounts. Policy enforcement lives in
configuration (`requireApiKey`, the one-time 'oauth' notice, `apiKeySource` on
SessionInfo/system_init), never in tampering with the credential chain. **The same principle
binds the Codex engine**: `codex login` is the operator's job, with **one sanctioned broker
(2026-10-08)**: on an explicit user action the gateway may run the official `codex login
--device-auth` under a profile's own `codexHome`, relay its link and one-time code (output parsed, never logged), and run
`codex logout` to sign out. WorkerDeck never reads `auth.json`, never runs `--with-api-key`, and never wires an
API key into the child or over the app-server's account RPCs - the operator's session env is
passed through whole, but no env key is a credential route on this surface (`CODEX_API_KEY` is
read only by `codex exec`, which we no longer ship; the canary pins that), so availability
comes from `codex login status` alone, and the probe surfaces exit codes and fixed reason
strings only, never `codex login status` output (it contains a masked key fragment). **The Gemini engine** spawns the official `agy acp`; WorkerDeck never reads agy's keyring or
`~/.gemini`, never runs its OAuth itself and never spoofs its user agent. A profile authenticates with a
Gemini API key the operator saved in its `geminiHome` (0600 file, by hand or through `PUT /v1/profiles/:name/gemini-key`;
injected as `GEMINI_API_KEY`, never in a response or log), with agy's own cached login, or on a Google Cloud project
(`gcpProject`: agy reads the operator's gcloud ADC itself via `AGY_ADC_AUTH`; WorkerDeck never touches that file). Compliance/legal review is settled (2026-10-07); the README "Auth & Anthropic's terms" section
and the auth guide say so. Whether OpenAI's terms restrict headless
ChatGPT-subscription codex use the same way is unresolved and mirrors the same posture.
