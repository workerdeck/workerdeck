# Development

## Tooling

**Always `roam index --force` before reading roam's output.** It takes ~4s on this repo (493
files, 4.8k symbols), and a stale index is worse than none: it reports metrics against a tree
that no longer exists, and the alerts read as findings about your change when they predate it.
One caveat when you do read it - this is a library monorepo, so a package's *public* exports
have no in-repo caller and roam scores them as `dead_exports`. That number is not a defect
count.

pnpm workspace + turbo (`pnpm typecheck|test|build|lint`); typecheck is `tsgo` (TS 7 preview) and
covers `smoke/` + `examples/` too via `typecheck:extras` (they are private workspace packages
with no scripts, so turbo never runs them); lint oxlint (`.oxlintrc.json` - it must keep that exact name or oxlint
silently runs on defaults); format oxfmt (`.oxfmtrc.json`, `pnpm format`, format-on-save via the
`oxc.oxc-vscode` extension - rules and rationale in `docs/CODE-STYLE.md`); `build/` via tsdown
only on `prepack`/CI. Dev never builds
- the `@workerdeck/source` export condition resolves packages to `src/index.ts` (Node runs with
`--conditions=@workerdeck/source` + swc-node; Vite/vitest set `resolve.conditions`, vitest also
aliases). `pnpm start:prod` is the other side of that coin and the surface to judge a release
candidate on: `pnpm build` then the built `packages/cli/build/cli.mjs` with **no** conditions
flag, so imports resolve to each package's `build/` and the dashboard is `@workerdeck/web`'s
prebuilt `dist/` - production React, not development. It runs on 8788 with state in `/tmp`
(`examples/prod-server.config.mjs`), deliberately beside `dev:server` on 8787 rather than
replacing it, so the two can be compared without stopping either. The difference is not
academic: measured on one 976-row session at a pinned width, dev and prod share a p50 but dev's
p95 is ~2× prod's (~21ms vs ~11ms) - all of it dev-mode React in the tail.
**A `dev` script that runs two watchers must run them under one supervisor, never `a & b`.**
`apps/vscode` used `node esbuild.mjs --watch & vite build --watch`: the `&` backgrounds the first
watcher *inside* the `sh -c`, so when turbo (or the terminal) went away the shell and the vite half
died and esbuild was reparented to init. It leaked exactly one orphaned watcher - each still
holding an `esbuild --service` child - per `pnpm dev` run, and four had accumulated over three days
before anyone noticed. Both multi-watcher packages now use `concurrently`, which forwards the
signal to its children; the check is one line: start `pnpm dev`, kill the `pnpm` pid, then
`ps -eo pid,ppid,command | grep esbuild` and expect nothing.

**`packages/ui` has two browser harnesses and they answer different questions.** `pnpm storybook`
(port 6006, `storybook:build` for a static copy) is the **component catalog**: does every state of
a component look right, in both themes, at the width it ships at. `packages/ui/dev/` (`pnpm dev`,
port 5193) is unchanged and stays the **measurement** harness for the terminal renderer - the
character-cell overlay (`dev/grid-audit.ts`), the height audit against real DOM
(`dev/height-audit.ts`), the scroll perf sweep (`dev/perf-audit.ts`) - which are questions about
one running surface, not about a component's states, and which `dev/` could only have answered
for components by growing a second app inside itself. `.storybook/main.ts` resolves the `@workerdeck/source`
condition like every other dev entry, so there is no build step between an edit and the story;
`.storybook/preview.tsx` puts **theme** (dark/light, set on `document.documentElement.dataset.theme`
because half the tokens are declared on `:root` and would not follow a scoped wrapper) and
**surface** (sidebar/editor/panel, since a card's fills were picked against the sidebar and
reviewing one on the page's default ground is reviewing it against a colour it never ships on) in
the toolbar as globals rather than as story args. Stories live in `stories/` and are framed at
**310px** - the auxiliary bar's width, and near enough every sidebar's - because what truncates
first is a list card's whole difficulty and a card reviewed at 900px was never asked its hardest
question. Both harnesses are dev-only and **unpublished**: `files` is `build` + `src`, and
`storybook-static/` is gitignored. `tsconfig.json`'s `include` covers `stories/**` and
`.storybook/**`, so a broken story fails `pnpm typecheck` rather than only at 6006. The
`Sessions/SessionItem` stories carry the **selection model** in full - one story per fill (nothing,
session, sub-agent, and a task key that must change nothing), plus `Selection · interactive`, which
is wired to real state and prints what a host would have received, because three fills and two
grains is a thing to click through rather than to read a table about.

In-package imports use explicit `.ts` extensions. Releases go through **pnpm only** -
`npm publish` would ship `workspace:*` verbatim; see the packaging section of `docs/GOTCHAS.md`
before touching versioning or the publish workflow.

## Rust (`crates/`)

A Cargo workspace at the repo root, outside pnpm and turbo: `pnpm test` never runs it, CI runs it
as its own `rust` job. The toolchain is pinned in `rust-toolchain.toml` (1.98, with `rustfmt`,
`clippy`, the two Android targets and the iOS device and simulator targets), so `rustup` installs it on the first `cargo` call.

```sh
cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
pnpm fixtures:golden                          # TS reducer -> crates/core/tests/conformance; --check in CI
WD_CONFORMANCE_WRITE=1 cargo test -p wd-native --test conformance   # Rust -> planner + VT goldens
node crates/bench/fixtures/gen.mjs            # synthetic, deterministic: session.jsonl + shell.txt (gitignored)
cargo run --release -p wd-native-bench        # the workloads, as JSON; `-- <dir> dump|dump-vt` for the cross-checks
cargo run --release -p wd-native-bench -- <dir> live   # LiveSession per frame, no FFI: tells core cost from binding cost
ANDROID_NDK_HOME=~/Library/Android/android-ndk-r30 cargo ndk -t arm64-v8a build -p wd-native-ffi --release
cargo build -p wd-native-ffi && cargo run -p wd-native-ffi --features cli --bin uniffi-bindgen -- \
  generate --library target/debug/libwdffi.dylib --language kotlin --out-dir <dir>   # or --language swift
```

`apps/android` is a Gradle build (JDK 17 or 21, Android Studio's bundled JBR preferred; see the JDK note under Testing):
`./gradlew :core:testDebugUnitTest` builds the host `libwdffi` (Cargo profile `host`: release
unstripped, since `strip` drops the metadata uniffi-bindgen reads on Linux), generates the Kotlin bindings and
runs the JVM tests against the real core; `./gradlew :core:assembleRelease` adds the `cargo ndk`
cross-build (arm64-v8a, x86_64) and packs both into the AAR. CI runs both in its `android` job.

No Android Studio needed: `pnpm android emu [--headless]` creates the `WorkerDeck_API36` AVD (Pixel 8,
API 36 arm64) on first use and boots it, `pnpm android stop` shuts it down, `pnpm android gradle
<task>` runs Gradle with a JDK it accepts (Android Studio's JBR if present, else a 21 or 17), and
`pnpm android adb <args>` is the SDK's adb (`apps/android/scripts/android.sh`). Needs the SDK's
`emulator`, `platform-tools` and `cmdline-tools`, and a JDK 17 or 21 when Android Studio is absent.

`pnpm android dev [--headless]` is the one-command test rig: a private gateway from source on
`127.0.0.1:8790` (key `androiddevkey`, a config that only turns shells on, an empty state under
`/tmp/wd-android` with only a copy of `~/.workerdeck/profiles.json`, so no real session shows up), the emulator, and the debug app installed and
launched. Debug builds pre-fill pairing with `http://10.0.2.2:8790` and that key; release builds
leave it empty. `pnpm android dev stop` stops both. The emulator gets 2 cores (`WD_EMU_CORES`) at background priority
(`taskpolicy -b`): headless it draws with SwiftShader on the CPU, so stop it when a check is done. It never touches the dev gateway. Release builds
sign with the upload key when `WD_UPLOAD_STORE_FILE`, `WD_UPLOAD_STORE_PASSWORD`, `WD_UPLOAD_KEY_ALIAS`
and `WD_UPLOAD_KEY_PASSWORD` are Gradle properties (`~/.gradle/gradle.properties`), else the debug key.
CI uploads every `android` job's release APK as the artifact `workerdeck-android-<run>` (version code = run
number, name `0.1.0+ci.<run>`), signed with the upload key when the repo secrets `WD_UPLOAD_KEYSTORE_B64` (the
`.jks`, base64), `WD_UPLOAD_STORE_PASSWORD` and `WD_UPLOAD_KEY_PASSWORD` exist, else with the runner's throwaway
debug key (installs only on a device without an earlier build).

Performance, with the rig up: `pnpm android profile` regenerates the baseline and startup profiles into
`app/src/release/generated/baselineProfiles/` (commit them; `profileinstaller` ships them), and `pnpm android bench`
runs the `:baselineprofile` macrobenchmarks (cold start to the sessions list, transcript fling frame times, each
with and without the profile). Both drive the `.bench` app id, so the everyday app's pairings are never touched,
and pair it with the private gateway at `127.0.0.1:8790` through `adb reverse`, so a phone works as well as the
emulator. Measure on a phone: the headless emulator renders in software and its startup spread (350 to 2500 ms)
hides any difference. Debug builds log janky frames with their screen: `adb logcat -s JankStats`.

`crates/ffi` is the apps' door into the core (UniFFI, lib `wdffi`, package and module names in
`crates/ffi/uniffi.toml`); its byte-buffer formats are in `docs/NATIVE-CORE-SNAPSHOTS.md`. Library
mode picks `uniffi.toml` up by itself: do not pass `--config`.

Android needs `cargo install cargo-ndk` and an NDK (r30 locally; CI uses the runner's
`ANDROID_NDK_LATEST_HOME`). The stripped arm64 `libwdcore.so` is about 0.7 MB, and its `LOAD`
segments are 16 KB aligned (NDK r28 and later default to it), which Google Play requires of every
native library; check with `llvm-readelf -lW` (alignment `0x4000`) after any linker-flag change. The fixtures are
synthetic by rule: never real transcripts in the repo.

## Native build lock

Agents build Rust one at a time, in one shared checkout (Tobias, 2026-12-14; adapted from CDDA's setup).

- **Every Rust build goes through the lock:** `scripts/locked <member> <command...>`, e.g.
  `scripts/locked astra-builder nsh test` or `scripts/locked opus-builder cargo test -p wd-native`. That covers
  `cargo check/clippy/build/test` and every `nsh` command that compiles (`check`, `test`, `run`, `build`, `package`).
  Formatting and file reads need no lock. `scripts/locked --status` shows the holder, the queue and the machine slots.
- **Enforced:** the root `.cargo/config.toml` runs rustc through `scripts/rustc-guard`, which refuses a compile from an
  agent session (Claude Code, Codex, Gemini) outside the lock. Tobias's terminal and editors pass.
- **Machine slots:** besides the project lock, a build takes one of `WD_BUILD_SLOTS` (default 2) flock files in
  `/tmp/build-slots` (`BUILD_SLOTS_DIR`), which other projects (CDDA) can share, so two projects never oversubscribe the cores. Jobs and
  test threads are capped at 6. Locks live in `/tmp/workerdeck-locks`, outside `target/` (Codex sandboxes cannot write `~/.cache`).
- **One tree, folders per agent.** Native work happens in one checkout; each member owns its folders, stages explicit
  paths only (never `git add -A` or `commit -a`) and never commits another member's hunks. Worktrees only for a change
  that cannot keep HEAD building in small commits.
- **Build the least you need:** `-p <crate>` while working, `nsh test` once before reporting. Never `cargo fmt --all`
  (it rewrites files other members own); format the files you changed.

## Isolated instance

Feature work runs against a throwaway instance, never the everyday gateway (which hosts the fleet and restarts only
on Tobias's word). From a worktree (`docs/WORKTREES.md`) or the main checkout:

```sh
pnpm dev:isolated [--port N] [--name SLUG] [--build]
pnpm dev:isolated stop [--name SLUG]
```

It opens a VS Code with its own `--user-data-dir` and `--extensions-dir` under `${TMPDIR}/wd-dev-<slug>`, the
extension loaded from this checkout (`--extensionDevelopmentPath`), and user settings that point Host Mode at
this checkout (`binaryPath` = `scripts/workerdeck-dev`), its own `stateDir` (seeded with a copy of
`~/.workerdeck/profiles.json`), an empty config, `keepAwake: off` and shells on. Host Mode
is the only launcher, so **Restart Server** in that window is the restart loop. The slug defaults to the
checkout's folder name and the port to one derived from it (8800 to 8899), so two worktrees do not collide.
`WD_DEV_CODE_ARGS` passes extra arguments to that VS Code (`--remote-debugging-port=N` to drive the window over CDP).
`--build` rebuilds the web dashboard (otherwise only when missing); the extension is rebuilt on every start, which takes about a second.

Not isolated: profiles point at the real engine homes, so transcripts, Claude/Codex history, tokens and rate
limits are shared, and real turns cost tokens. Git worktrees and `.workerdeck.json` markers are the repo's.
A workspace `.vscode/settings.json` with `workerdeck.host.*` would beat the isolated user settings; the script
warns if it finds one.

## Context health

A long session fills its window and then forgets or degrades; auto-compact stays off, so the lead watches it.
The lead reads every member's `contextUsage.totalTokens` from `peers_list` (absolute tokens, not percentages)
at each task report or hand-off and at least every half hour while the team works.

| Members | Checkpoint at a natural break | Target | Hard cap |
| --- | --- | --- | --- |
| Lead (Claude) | `/dev:wrapup` before ~350k | | |
| Claude members (Opus, Mythos, Fable) | 250k | under 400k | 600k |
| Gemini members (Neon) | 200k | under 300k | 500k |
| Codex members (Astra) | 70% of the window (~180k of 258k) | | 85% |

A checkpoint happens when a task is done, not mid-task: the member commits, writes or updates its handoff in
`_docs/plans/<TOPIC>-HANDOFF.md` (done, remaining, decisions, API changes, how to bring back anything it had
running), stops its shells and isolated windows, and says so. The lead then runs `peers_reset` with a
self-contained prompt pointing at the handoff (a reset is refused while the member has a running shell), or
with no prompt when the member has nothing queued. At the hard cap the member stops after its current step and
checkpoints even mid-task. Any member also gets a reset when it switches area, whatever its size.

## Safe restarts across the fleet

Tobias's dev gateway hosts other projects' agents, and the decks (mini, MAGWIN) host more. Restarts are
always Tobias's to run by hand; an agent never restarts a gateway.

**A restart ends every turn and every PTY shell** on that gateway, and Tobias pauses the fleet
himself first. When he asks the lead agent (WD-Lead) to coordinate it instead, the procedure is:

1. **Inventory.** `peers_list` shows every session on this gateway; the decks are asked on their
   own gateways. `peers_peek` each one that matters: `status` says whether a turn runs, but an idle
   session can still own a long-running shell (a dev server, a build), so read its recent lines.
2. **Ask to pause.** `peers_send` to each session that is running or owns a shell: say what is
   about to restart and what will die with it, ask it to reach a safe stopping point, write its
   handoff (including how to bring back anything that dies), and reply "paused". Message a team's
   **lead** only; it pauses its members. Do not ask an idle session with nothing live.
3. **Wait for every "paused".** Replies arrive as peer messages. Record each one's bring-back
   steps (e.g. which dev server to restart in which shell) so they can be handed to Tobias.
   A "paused" does not stay true: a session that runs `context_reset` wakes on its queued prompt
   and starts working again, so ask agents to pause rather than reset, and treat a planned reset
   as not paused yet. A peer message wakes an idle session too, so tell paused agents to send
   nothing to each other (not even an ack) until the restart is over.
4. **Remote decks first.** Upgrade and restart them per gitignored `_docs/CONSUMERS.md`; their
   `npm run restart` runs `workerdeck guard` first, which counts turns, running shells and
   background tasks (from 3.10; older decks count turns only). A process an agent started outside
   both (a plain `nohup`) is invisible to it, so step 2 still applies there.
5. **Re-run `peers_list` immediately before reporting**; every session must be idle. Members of
   other teams are not in your list (`teamReaches`), so for them you have only their lead's word;
   say so.
6. **Report to Tobias** that the fleet is paused, with the bring-back steps, and let him do the
   restart.

## Testing

**The test task graph.** `test` and `typecheck` depend on `^transit`, a task with no script whose
only job is to carry each dependency's source hash, so editing `core` re-runs its consumers'
tests and leaves unrelated packages cached. The root `package.json` must never depend on a
workspace package: turbo folds the root's internal dependencies into the global hash, so one such
edge invalidates every task on every edit. That is why `smoke/`, `conformance/` and `examples/`
are private workspace packages holding their own `workspace:*` deps. A test that reads a fixture
outside its package names it in a package `turbo.json`. Check a change to any of this with `pnpm exec turbo run test --dry=json`:
edit one package's source and confirm only it and its dependents change hash. Publish runs
`turbo run test --force`; CI starts cold anyway.
**One vitest config.** Every package's `vitest.config.ts` is `workspaceTestConfig()` from the root
`vitest.shared.ts` (the source alias, the include glob, per-package overrides). Measured on the
4-CPU Linux rig, the default worker pools beat any cap (default 40.9 s, turbo 2 x 2 workers
48.3 s, 1 x 4 59.9 s) because the suites wait rather than compute; `--no-isolate` halves import
time but leaks state between files (server and core both fail) and does not move wall time.
The shared default pool is `threads` (8 to 10% less CPU on the pure suites); `server` and `cli`
(native PTYs, process-wide state) and `sandbox` (WASM memory caps) override it with `forks`.
With the fixed waits gone the suite is CPU-bound on 4 CPUs, and most of that CPU is evaluating
each test file's module graph (the `core` barrel alone is ~0.4 s per file); vitest's
`viteModuleRunner: false` cannot load `.tsx` or the server's parameter properties, and
`fsModuleCache` only helps a warm local run. **Waiting in a test:** never a fixed sleep to
establish readiness; await the event, or use `until`/`eventually` (`server/test/helpers.ts`,
`eventually` in core's `test/helpers/wait.ts`, `eventually.ts` in react and client), whose deadline is a hang watchdog only. A PTY suite
uses `ptySuite` (`server/test/shell-helpers.ts`), which fails at load on CI when
`@lydell/node-pty` is missing instead of skipping. A refused connection dials port 1, never a
port a closed server just freed (a parallel suite's `listen(0)` takes it); a test that must free
a port and bind it again picks one below the ephemeral range. CI runs the server suite on its own
runner and the real-PTY shell files again on macOS (the `/dev/tty` wrapper path).

`pnpm test` - core: fake `queryFn` harness (no CLI spawn) + a scripted JSON-RPC peer
(`connectFn`) for `CodexRunner`; server: real HTTP+WS integration incl. job routes + webhook
receiver (codex via the test-only `engines` adapter override); queue: fake runner; react:
reducer + bridge e2e - it carries **no jsdom and renders nothing**, the same split `ui` makes
below and for the same reason, so a hook's decisions are extracted into pure modules and pinned
there instead (`lib/attach-plan.ts`'s `planAttach`/`shouldWriteParting` are the whole of
`useClaudeSession`'s attach effect as values: seed-or-hold, warm-read gating, `afterSeq`, the
parting write-back). A test here that wants to render is a decision that has not been extracted
yet; **ui: the pure modules only, and deliberately so** - the terminal theme's
*geometry* needs real text layout, which jsdom does not have, so it is gated by
`dev/height-audit.ts` in a browser instead, while everything that is a string-or-array contract
(`terminalBlocks`, `runSummary`/`toolFamily`/`foldsTogether`, `collapsedResult`, `buildClusters`,
`textLines`) is unit-tested with no DOM at all. That split is the rule for anything added here: a
test in `packages/ui/test` that wanted a DOM belongs in the playground audit. `buildClusters` and
`railScale` are exported *for the test alone* (not from `index.ts`) - both have shipped pure-logic
bugs, which is the whole argument.
`apps/vscode` tests only modules that do not import `vscode`: Host Mode's gateway argv and the
`workerdeck service` glue (plist path, command lines, whether the installed argv is current). The
supervisor itself is checked by running the extension.
Peer messaging is pinned in three places: `core/test/peers.test.ts` (the dispatcher, envelope
and digest), `claude-peers` / `codex-peers` (each engine's declaration and delivery, through the
fake harness and the scripted peer) and `server/test/peers.test.ts` (scope, wake, the three
guards); what none of them can prove is that a real codex honours `dynamicTools` on resume.
Real-SDK smokes cost tokens and never run in `pnpm test`, but permission-path or
CLI-control-request changes need one - the fake harness can't validate those payloads - and **an
engine's process contract can't either**: any change to `CodexRunner`'s spawn options,
handshake, or event mapping needs `pnpm smoke:codex`. Smokes live in `smoke/`: `smoke:sandbox` and
`smoke:codex --canary` are free; `smoke:live`, `smoke:live-approval`, `smoke:media`
(the only check that the CLI accepts image/PDF/text attachment blocks at all) and the full
`smoke:codex` are not. The shell write path has its own, `smoke:shell-write [claude|codex|all]`
(paid; `smoke:live` is the provider engine and never reaches it): its own gateway on 8792 with
`--shell --shell-agent-write gated`, the agent drives `smoke/tui-demo.sh` through `shell_run`,
`shell_write` and `shell_kill` with every card checked for its payload, a denied card must create no
shell, the takeover runs end to end (a `$` of the smoke's own, the agent's write refused by name,
`shell_request_write` allowed, the write lands, a REST revoke, the next write refused), and it reports what claude `dontAsk`/`auto` and codex `auto` do. It drops
`WORKERDECK_AUTH_KEY` from the child's env, since its loopback gateway runs without auth. Still
unproven: whether a real codex honours `dynamicTools` on `thread/resume`. **`smoke:live` does not
cover the provider engine's approval path** - it
drives tools by hand and configures no executor, so it never reaches `#dispatchSingle`; that is
what `smoke:live-approval` is for. It edits the first tool call at approval and proves the edit
ran from a **VFS entry** rather than from anything the model says, so it does not rest on a model
behaving; it fails on both assertions against a runner without the amend.
`smoke:context-reset [claude|codex|all]` (paid) drives a real engine through the real `ContextResetService`: the agent calls `context_reset`, the reset lands with its reason after the turn, the prompt opens the fresh conversation, the old context is gone, the gateway tools still answer, and an immediate second reset is refused; any change to `context-resets.ts` or a runner's `clearContext` needs it.

`smoke:lead-agents [claude|codex|all]` (paid, own gateway on 8794) drives `agent_create` and `agent_done` on real engines: a lead in bypassPermissions still gets the tool's own card, the temporary member it creates reports with `agent_done`, the lead receives the handoff and the member retires keeping it, and a declined create makes nothing; any change to `lead-agents.ts`, `agent-tools.ts` or a runner's `#proposeAgent` needs it. It does not yet drive `agent_update` or `agent_remove`.
`smoke:cut [all|claude]` (paid, own gateway on a free port) drives the conversation cut against the real CLI: reply stamps incl. an early interrupt, the REST cut, a typed `/clear` (queued and acked), `context_reset` on a named session, the engine switch at the cut, and the engine store listing every conversation; any change to `conversation-cuts.ts`, `prompt-acks.ts` or a runner's reply stamping needs it.
`smoke:background [claude|codex|all]` (paid) proves live `tool_output` on both engines and claude's move to the background: the blocked call returns, a queued message is answered while the command still runs, the completion arrives; any change to `tool-output.ts`, `task-output.ts` or the codex delta mapping needs it.
Three more the list above omits. `smoke:mcp --probe` is **free** - it connects to the real
DeepWiki server, asserts the tools come back namespaced, and exits before touching a model;
without `--probe` it grants those tools to a real session and costs tokens. `smoke:restart` spawns
its **own** gateway on its own port and state dir (never the one you are running) and is the only
thing that shows a real `claude`/`codex` resume works - `server/test/dormant.test.ts` drives a fake
engine, so it proves the record and the routes, not the feature. `smoke:attach` costs nothing and
attaches to a session that already exists: **run it before calling any new replay rule finished.**
It keeps text and non-text parts apart, which is the measurement `truncateResults` shipped
without, and `--capture <file>` dumps every frame as JSONL so a control session can be diffed
byte-for-byte across a rule change.
**iOS is invisible to pnpm** and has two test surfaces of its own, both outside `pnpm test`:
`swift test` in `apps/ios/WorkerDeckKit` for everything pure (the protocol mirror, the REST
client, the core bindings; the reducer, planner and VT are Rust's and tested in `crates/`), and
an **XCUITest target** for the handful of claims only a real touch can settle. The second is new and corrects a belief this repo held for months - that the app
target could not be tested, because idb's synthetic input never lands. That was idb-specific:
XCUITest drives the app through `testmanagerd` and works. So a hit-testing claim ("these two
controls in one list row take separate taps") is now a test rather than an argument, which is
exactly the kind of thing that had been shipping on a screenshot. `docs/CLIENTS.md` §`apps/ios` has
the command and the xcodegen scheme gotcha that comes with adding a second target.
**Android Gradle wants Android Studio's JDK** (`JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"`,
what `scripts/android.sh` falls back to): the default JDK 26 fails with a bare "26.0.1", and a GraalVM 21 picked by
`java_home -v 21` compiles but fails the unit tests in `jlink`.
**The UI suite is heavy (about 5 minutes, every test relaunches the app over the 60-turn fixture), so it runs
in tiers.** While a slice is in progress run only the classes it touches (`-only-testing:WorkerDeckAppUITests/<Class>`);
the full suite runs once before a commit. Logic belongs in a Rust unit test, not a UI assertion. Build the core with
`apps/ios/scripts/build-core.sh --sim` for test runs (simulator and macOS slices only; the phone needs the default
build), never `--debug` for an app build: that links a simulator app that dies in dyld at launch, one macOS crash
dialog per test. Prefix the test command with `taskpolicy -b` to keep the machine responsive while it runs.
Every test launches through `launchPreview` (`App/UITests/UITestSupport.swift`), which sets `UIPREVIEW_STILL` (animations
off); a test reaches a far row through a jump (the rail, the catch-up bar), never a run of swipes, and takes
screenshots only under `TEST_RUNNER_WD_UI_SNAPS=1` (a failure records its own).


## Measuring and reproducing in VS Code over CDP

A webview bug or a pixel question is answered in a **throwaway** VS Code, never the one the fleet runs in: start
`Code` with `env -u ELECTRON_RUN_AS_NODE`, its own `--user-data-dir` and `--extensions-dir`,
`--extensionDevelopmentPath=apps/vscode` and `--remote-debugging-port=<port>`. Point it at a private gateway, not the
dev one: settings `workerdeck.host.enabled: true` and `workerdeck.host.port` on a gateway you already started there
(Host Mode adopts a gateway it finds on its port), e.g. `createWorkerServer` with the `PeerRunner` test adapter and
`allowUnauthenticated`, which seeds agents and teams with real faces and no engine. Rebuild the webview with
`vite build` in `apps/vscode` and run **Developer: Reload Webviews**.

- The workbench is the `page` target in `http://127.0.0.1:<port>/json`; drive it with `Input.dispatchKeyEvent` /
  `dispatchMouseEvent` (Cmd is modifier 4; Cmd+C needs `commands: ['copy']`) and `Page.captureScreenshot`.
  Screenshots are device pixels: divide by the window's scale for CSS coordinates.
- Each webview view is its own target (`purpose=webviewView` in the url); `Runtime.evaluate` there, then
  `document.querySelector('iframe').contentDocument` is the view's DOM. Measure with `getBoundingClientRect` and
  `getComputedStyle`, not from screenshots: an occluded window paints lazily.
- A first-run VS Code opens a sign-in and theme dialog over everything; click through it before measuring.
