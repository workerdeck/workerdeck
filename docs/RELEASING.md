# Releasing

The wrapup checklist and the release ledger. Dispatched from `AGENTS.md`.

## Wrapup Config

- check: `pnpm lint` + `pnpm typecheck`. **Read the warnings - do not grep for `error`.**
  `wd(max-comment-lines)` is a warning by design (`docs/CODE-STYLE.md` § Comments says why a line
  count cannot express the rule), so a run that greps for errors reports clean while the one check
  that watches comment prose is firing. It fired on 2026-09-02 and was filtered out; the prose
  shipped and needed a follow-up commit to strip.
- test: `pnpm test`
- push: yes - branch `master`, repo is public, and every push deploys the docs site.
- version_bump: yes - `pnpm version:set <x.y.z> && pnpm install --lockfile-only && pnpm fix:dashes`.
  The rules behind it are in "Rules learned from releases" at the end of this file.
  - `pnpm fix:dashes` is not optional: `npm version` rewrites each `package.json` and expands any
    escaped em dash (backslash, u, 2014) back into a literal one, so the ratchet fires on the bump itself.
  - Never run the bump in the checkout a live dev gateway runs from: `pnpm install --lockfile-only`
    still installs. Bump in a worktree, or with the gateway stopped (4.3.0 incident).
  - `version:set` covers the 12 packages plus `apps/vscode` and `apps/embedded`. `workspace:*` needs no
    bumping, so the lockfile step is a no-op. It is not idempotent (a re-run at the same version
    fails on "Version not changed"), so add a new workspace member to its filter before the bump.
    `apps/ios` and `apps/android` have no `package.json`; a bump does not reach them.
  - Versions are aligned: every package takes the number, even one whose API did not change.
  - Gate the release with `turbo run test --force --concurrency=1`, never from turbo's cache.
- **post-publish: a missing package is staged, not lost. Wait, do not re-run.** npm holds a
  just-published version for minutes before it enters the packument, so a 404 or an `ETARGET`
  install failure against a green publish log is the expected reading, not a broken release. Read
  the staged-publish paragraph below before touching anything; it has cost two sessions now. The
  quickest tell: the package's npm page, Versions tab, lists the version as **Validating** (seen
  for `@workerdeck/core@3.12.0`, still validating 15+ minutes after a green publish).
- publish: yes - npm `@workerdeck` org, always through pnpm. Push a `v<x.y.z>` tag:
  `.github/workflows/publish.yml` runs `pnpm publish -r` under npm trusted publishing (OIDC, no
  NPM_TOKEN, automatic provenance), re-running the full CI gate, refusing a tag that disagrees
  with `packages/*/package.json`, and skipping versions already on the registry - a half-failed
  run is safe to re-run, and a prerelease tag goes out under `next`. Manual fallback is `pnpm
  publish:all`. Gatekeeper audit first. MIT (ui ships `src/` - allowlisted in gatekeeper.json).

  **Never `git push --tags`. Push the one tag by name:** `git push origin master && git push origin
  v<x.y.z>`. On 2026-09-02 a `--tags` push sent a **local-only `v0.10.0`** that had been created
  during the 0.10.0 cycle and never pushed. The publish workflow's guards did not catch it and
  could not: at that tag the tree's `package.json` really does say 0.10.0, so the tag agreed with
  the versions, and 0.10.0 had never reached the registry, so the skip-what-exists rule had nothing
  to skip. It published 0.10.0 to nine packages and **moved every `latest` dist-tag backwards** -
  `npm i workerdeck` served a weeks-old build on protocol 7. Recovery is
  `npm dist-tag add <pkg>@<current> latest` per package (npm forbids unpublishing); the bad
  versions stay on the registry forever. Check `git tag` against `git ls-remote --tags origin`
  before any release: a local tag the remote has never seen is a loaded gun.

  **A just-published version reads as *absent*, not as stale - do not re-run on that evidence.**
  npm accepts a publish and holds the version **staged** for a few minutes before it enters the
  packument. In that window the gap is not a cache you can bust: `npm view <pkg> versions` omits
  it, the version document 404s, and a real `npm install` of a package depending on it fails
  `ETARGET` - with `--prefer-online` and a brand-new `--cache` directory. On 2026-09-14 nine of
  ten packages went live within a minute and `@workerdeck/protocol@2.3.0` did not, which looked
  exactly like a lost publish that had broken every dependent, and the run was re-triggered. The
  re-run is what told the truth: **`409 Cannot publish over previously staged version`** - the
  first publish had worked all along. Read a 409 saying *staged* as "it is there, wait", never as
  a conflict to clear. The workflow's own `✅ Published` line is the authority; the registry catches
  up. Waiting costs minutes, and a re-run against a genuinely half-published release is the one
  operation that can make things worse.

  It happened again on 2026-09-19 with 2.9.0, same shape: nine packages live within a minute,
  `@workerdeck/web` absent for about five, and `npm i workerdeck@2.9.0` failing `ETARGET` because
  the CLI pins it exactly. Two refinements from that run. **The registry catches up before your
  local npm does**: once the version document returned 200, `npm install` still failed until
  `npm cache clean --force`, so a stale packument in `~/.npm` outlives the staging window and is
  the *last* thing to rule out, not the first. And **check this entry before reacting at all** -
  the run that produced this paragraph rediscovered the 2026-09-14 incident from scratch, read a
  green publish log as a broken release, and was minutes from re-triggering the workflow. The
  order of evidence is: the workflow's `✅ Published` line, then the registry version document,
  then your local cache. An install failure is the weakest signal of the three.
- marketplace: yes, on the same tag - `.github/workflows/publish.yml`'s second job, `vscode`,
  publishes `apps/vscode` to the **VS Code Marketplace** under the publisher **`silkweave`**
  (display `Silkweave`, domain `silkweave.dev`, owned by the Microsoft account
  `tobias.strebitzer@gmail.com` - the personal address). Reused rather than a new `workerdeck`
  publisher so the extension inherits the domain verification, and the verified checkmark when
  Microsoft's two 6-month clocks (domain age, publish age) run out. The listing is
  `https://marketplace.visualstudio.com/items?itemName=silkweave.workerdeck-vscode`.

  **This is the one credential in this repo that is not OIDC.** `vsce` authenticates with a
  long-lived Azure DevOps PAT in the `VSCE_PAT` repo secret, scoped **Marketplace → Manage** and -
  the part everyone gets wrong once - **All accessible organizations**; a token scoped to a single
  org fails to publish. So the job is deliberately fenced: it `needs: publish` (npm first), skips
  prerelease tags entirely (the Marketplace has no dist-tags, so `next` has nowhere to go), and
  **warns and skips rather than failing the release** when the secret is absent. A 401 there is
  almost always an expired or single-org token; rotate and re-run. Manual fallback is
  `pnpm package && pnpm exec vsce publish --no-dependencies --packagePath workerdeck.vsix` from
  `apps/vscode`, or a hand upload at
  `https://marketplace.visualstudio.com/manage/publishers/silkweave`, which keeps the PAT off disk.

  Version is the repo's, in lockstep with the packages - the Marketplace **rejects re-publishing
  an existing version**, and the job re-checks the tag against `apps/vscode/package.json` because
  the npm job's check only walks `packages/`. Keep `apps/vscode/CHANGELOG.md` in step; it is the
  Marketplace's Changelog tab and the extension's own record, separate from this ledger.

  Three things about packaging this extension that are not guessable:

  - **`--no-dependencies` is mandatory**, and not merely a pnpm workaround. It skips vsce's
    `npm list --production` walk, which cannot read pnpm's symlinked `node_modules`. It is
    *correct* because the vsix ships no runtime `node_modules` at all - esbuild and vite bundle
    everything. If a real runtime dependency is ever added, it must be vendored into `dist/` the
    same way or the install breaks silently.
  - **`private: true` is not a blocker.** The 2.5.0-era note said vsce refuses to package a
    private package; it does not - `vsce package` and `vsce publish` both accept it (verified
    against 3.9.2, which went straight past manifest validation to auth). So `apps/vscode` keeps
    `private: true`, which is what stops `pnpm publish -r` from pushing the extension to npm. Do
    not remove it.
  - **Every relative path in `apps/vscode/README.md` must be an absolute URL.** vsce rewrites
    relative links at package time using `repository`, and it **ignores `repository.directory`**:
    in a monorepo `media/hero.png` becomes `…/raw/HEAD/media/hero.png` (the `apps/vscode/` prefix
    dropped, 404) and `../../docs/CLIENTS.md` becomes `…/blob/HEAD/../../docs/CLIENTS.md`. Both
    were verified broken and then fixed by writing the full URL, which vsce passes through. The
    README *is* the listing page, so **unpack the vsix and read `extension/readme.md`** before
    publishing: `unzip -q apps/vscode/workerdeck.vsix -d /tmp/vsix && grep '](' /tmp/vsix/extension/readme.md`.

  **Setting `VSCE_PAT` - the failure that cost four CI attempts.** `gh secret set` takes
  `--body <string>` and **reads stdin only when `--body` is omitted**, so
  `… | gh secret set VSCE_PAT --body -` stores the literal string `-`. It fails silently in the
  worst way: the job's own "is the PAT present?" guard passes, because `-` is a non-empty string,
  and the publish then returns `TF400813: The user 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' is not
  authorized` - the anonymous-identity sentinel, which reads exactly like a mis-scoped token. The
  correct form is `… | gh secret set VSCE_PAT` with no `--body` at all. **Also give the secret
  ~60s before re-running**: an attempt fired 8s after the write still used the old value.

  The diagnosis that error invites is wrong, and was wrong here: the Marketplace read endpoints
  (`/_apis/gallery/publishers/<pub>` and `…/extensions/<ext>`) return **200 for any valid PAT and
  302 anonymously**, so a 200 proves the token authenticates and says *nothing* about publish
  authority. `vsce verify-pat` is not a substitute - it **hangs**, twice reproduced, even with
  stdin closed. The only honest local check is to **publish an already-published version**:
  `vsce publish --packagePath <old>.vsix`. The Marketplace rejects a duplicate *after* it
  authenticates, so `already exists` proves write authority and publishes nothing.

  **First listing: 2.7.0, uploaded by hand on 2026-09-16**, through
  `marketplace.visualstudio.com/manage` rather than the CI job - a first listing is worth seeing
  before it is automatic, and the web upload needs no PAT on disk. The CI job takes over from the
  next tag. Two things that run counter to instinct while waiting on it: the extension reads
  `flags: public` and every asset is already on the CDN **before** validation finishes, so
  "it's live" is not the same question as "it passed"; the one that answers it is whether an
  `extensionquery` with `ExcludeNonValidated` (flag `32`) still returns the extension. And the
  CDN asset sizes are an exact check on what shipped - they matched the packaged bytes file for
  file, which is how the Changelog and License tabs were confirmed, both of them assets
  `.vscodeignore` had never admitted before that release.

  Open VSX - the registry Cursor, Windsurf and VSCodium actually read - is **not** done. Same
  vsix, different registry: `pnpm dlx ovsx create-namespace silkweave -p <TOKEN>` then
  `pnpm dlx ovsx publish apps/vscode/workerdeck.vsix -p <TOKEN>`, token from open-vsx.org via
  GitHub sign-in.
- catalogs: when `@openai/codex` moves, refresh `packages/core/src/engines/codex/catalog.ts` -
  the model table is extracted from the JSON embedded in the *platform binary*. The extraction
  script lived in that file's header comment until 2026-09-02 and lives here now, which is where a
  release procedure belongs:

      node -e 'const d=require("fs").readFileSync(process.argv[1]);
        const s=d.indexOf(`{\n  "models": [`);
        let i=s,n=0; do{n+=(d[i]===123)-(d[i]===125);i++}while(n);
        const c=JSON.parse(d.slice(s,i));
        for(const m of c.models) console.log(m.slug, m.display_name,
          m.visibility, m.supported_reasoning_levels.map(l=>l.effort).join(","))'\
        "$(node -p 'const{createRequire}=require("module");
          const w=require.resolve("@openai/codex/package.json");
          createRequire(w).resolve("@openai/codex-darwin-arm64/package.json")
            .replace("package.json","vendor/aarch64-apple-darwin/bin/codex")')"

  The **two-hop resolve is
  not optional**: under pnpm's strict layout `@openai/codex-<platform>` resolves only from
  `@openai/codex`'s own location, never the repo root (the same two hops
  `resolveBundledCodexExecutable` makes). Mapping rules when diffing: **`visibility: "hide"` does
  not ship at all** - not as a non-primary row, which is what the rule said until 0.153.4 made the
  difference matter. A hidden row is one OpenAI has taken out of its own picker, and 0.153.4 hides
  three kinds at once: the internal `codex-auto-review`, the retired (`gpt-5.4`, `gpt-5.4-mini` -
  the latter carries an `upgrade` block with a past `retirement_at`) and the specialised
  (`gpt-daybreak-blue/red-latest`, cyber-security variants, one of them explicitly
  cyber-permissive). Shipping any of them under "more models" offers a model the backend may no
  longer serve, or one no coding picker should suggest. Every `list` row ships, and ships
  `primary`. `reasoningEfforts` carries `supported_reasoning_levels` verbatim (it includes
  `max`/`ultra` beyond the SDK union - trust the binary, keep the strings open). Restate
  `provenance` with the binary version and the extraction date. Cross-check the result against
  `~/.codex/models_cache.json` if the operator has one - it is the *fetched* list the backend
  actually offers, and where the two disagree the binary is the older truth (at 0.153.4 the fetch
  had already dropped `gpt-5.4` outright and reworded Sol and 5.5).
  The **claude** catalog refreshes differently, and its procedure lives here rather than in the
  file: run `supportedModels()` on a throwaway SDK query (no tokens spent) and re-apply
  `modelOptionsFromSdk`'s shaping from `core/src/lib/normalize.ts`. `engine-capabilities.test.ts`
  keeps a verbatim copy of the extraction it was authored from (`RAW_CLAUDE`) and asserts the
  whole catalog equals the live shaping of it, so a drift fails a unit test rather than producing
  a wrong picker. Since SDK 0.3.284 the extraction includes the older versions too, so there are no
  hand-maintained rows left: regenerate the file, never edit a row. `pricing.test.ts` then fails
  on any catalog model the bundled table cannot price. `defaultModel` is deliberately absent - a claude
  profile's default is the operator's own CLI config. Restate `provenance` with the SDK version and
  the extraction date.
- docs: root AGENTS.md + README.md + docs/ + apps/docs (keep site content in sync with README)
- frontend_smoke: no (manual via `pnpm dev:server` + `pnpm dev:web`, which bind `$WD_DEV_HOST`
  and default to loopback - set it in your shell to reach them from a phone or tailnet, never in
  the committed script; `apps/embedded` has its own `pnpm dev`)
- co_authored_by: no (global)


## Rules learned from releases

Every rule here came out of a release or an incident, and names it. The ledger table below it is
the history; this list is what to remember. Some entries are product invariants that also live in
`docs/GOTCHAS.md` or `docs/PACKAGES.md`; they are kept here because the release that taught them
is the evidence.

### Tags, numbers and the release record

- **Never-published numbers stay unpublished.** `v0.14.0` was bumped and committed but never tagged
  (its content ships in 0.15.0; the registry goes 0.13.0 to 0.15.0). `v3.0.0`, `v3.6.0`, `v3.8.0`
  and `v3.9.0` are pushed tags whose CI gate failed before anything published; 3.0.1, 3.6.1, 3.8.1
  and 3.9.1 carry their content. 0.8.0 was absorbed into 0.9.0. Never publish any of them after the
  fact, and a version number can never be published again, even after an unpublish.
- **`package.json` is not the release record: npm and the pushed tags are.** Check all three, with
  `git tag --sort=v:refname` (plain `git tag` sorts lexically). 0.12.0 had a local tag nobody had
  pushed, so npm's latest was 0.11.0 while this file claimed it shipped. `git log v<latest>..HEAD`
  is the other half: 0.9.0 sat on master for 15 commits after it shipped.
- **Never `git push --tags`; push the one tag by name** (0.10.0 incident, 2026-09-02; the full
  account is under `- publish:`). Compare `git tag` with `git ls-remote --tags origin` first.
- **A Publish that failed before anything published is fixed and the tag moved** (3.15.0, 4.0.0's
  dry run, 4.1.0, 4.4.0). Re-running is safe only when nothing from the tag reached the registry.
  Auto mode refuses remote tag deletion, so the move is done from Tobias's terminal (4.1.0). A
  tag pushed and its Publish cancelled can be re-tagged at the release commit (3.15.0).
- **Gate with `turbo run test --force`.** 3.15.0 failed Publish because the local gate read a stale
  test result from turbo's cache. Dispatch Publish with `dry_run` on the branch first: 4.0.0's
  dry run found three server tests failing on a clean runner that load had been hiding.
- **Judge `pnpm lint` by exit code, not by a filtered read** (`v3.9.0`: control characters in a
  parser and a module-level arrow in a fixture, missed locally because the output was filtered).
- **A new package cannot go out through trusted publishing on its first version.** Publish it by
  hand from Tobias's terminal first (dependency order: relay-client before relay in 3.3.0), set
  trusted publishing, then push the tag; the workflow skips versions already on the registry.
- **A package stuck Validating for 45+ minutes needs a new number for every package** (3.12.0:
  `@workerdeck/core` hung while 11 of 12 went live; 3.12.1 republished with no code change, since
  the CLI pins exact versions). If it hangs again the hold is content-triggered: open an npm
  support ticket instead of bumping again. The usual staging is a few minutes, up to eight
  (4.3.0 to 4.8.0 each had four to nine packages staged); wait, do not re-run.
- **The Marketplace job has its own failure modes** (2.7.1 took four attempts, none the extension's
  fault; see `VSCE_PAT` under `- marketplace:`). The first listing (2.7.0) was uploaded by hand
  through the web form on purpose. `engines.vscode` is a floor (`^1.145.0` from 4.5.0, `^1.146.0`
  from 4.6.0); Cursor and Windsurf are not supported targets.
- **Gateway, relay and clients must upgrade in step.** Upgrade the relay before the gateways in
  3.7.0 (a multi-owner gateway on an old relay publishes nothing). 4.0.0 bumped relay wire to 2 and
  a gateway refuses pre-4.0 state on boot (`UnsupportedStateError`); installs migrate once with the
  uncommitted one-off tool. 4.8.0 changed the auth key and removed the migration: devices pair again.
- **Release notes must name what can change a working setup** (3.1.0: refused host-authority create
  fields for non-operators, `WORKERDECK_AUTH_KEY` hidden from agents and shells, foreign `Origin`
  refused on a keyless gateway, CSP on the dashboard, 0600 stores, narrowed `unseenCount`).

### Versioning and the wire

- **`PROTOCOL_VERSION` is locked.** 1.0.0 collapsed 7 to 1 as the last free reset; every breaking
  wire change since costs a bump and a mismatch banner (protocol 2 in 4.0.0). Every breaking change
  to the published API costs a major. The relay wire is its own `RELAY_WIRE_VERSION` in
  `relay-client` (3.3.0; 2 since 4.0.0), never the client protocol.
- **Additive, optional wire fields do not bump.** Check against the strictest reader: iOS's
  hand-mirrored decoder maps an unknown event `type` to `.unknown`, which is what made
  `context_compacted` affordable (1.2.0). A rule with no wire shape (`replayRetains`, the
  `sdk_event` coalesce key, `logCoalesceKey`) bumps nothing; a property test shows a client that
  never heard of it is bit-identical after the fold (0.17.0, 2.14.0).
- **A change to a field's meaning, not its type, stays a minor but is a decision** (2.9.0: unread
  scoring). Absent and empty are different answers on optional lists (2.4.0: `notify: []` means no
  alerts, omitted leaves the record alone); never collapse them into one nullish check.
- **Major versus minor is the maintainer's call and has gone both ways.** 2.0.0 and 3.0.0 priced
  removed `ui` exports as majors (3.0.0 because density had been public since 0.12.0). 2.1.0 was a
  minor for a nine-day-old toggle nobody outside the repo wired; 3.1.0, 3.3.0, 3.4.0 and 4.1.0 took
  breaking items as minors because there are no outside consumers before launch. Do not read
  the exceptions as softening the 1.0.0 rule.
- **Every mutation names its conversation** (4.0.0): a stale client must not act on a newer one.
  Client-local state (read marks, view config) resets on upgrade by decision, with no stored-value
  upgrades; 4.8.0 removed legacy migrations and pre-4.0 guards (no users before launch).
- **A host-only field is host-only by construction** (2.13.0 `instructions`): absent from
  `CreateSessionRequest`, refused by both create doors. `routes/create-vet.ts` is the one ladder for
  `POST /sessions` and the `session` block of `POST /jobs`; it projects the untrusted body through
  protocol's `pickCreateSessionRequest` allowlist before anything reads it (`extraOptions` was
  spread after the vetted `permissionMode`, so an unseen key could bring bypass back). The
  allowlist is a `Record<keyof CreateSessionRequest, true>` so a new field fails typecheck.
- **Tool titles are untrusted display text** (1.3.0): flatten to one line, strip control characters,
  clamp by code point, drop when it restates the name. Resolve at render time, not onto the item
  (iOS resolves in the reducer because its plan cache keys on the row value); `tool_titles` stays out
  of `replayCoalesceKey`; an engine's own tool names (`Bash`, `Read`, `Task`) stay untitled.
- **`context_compacted` appends, it does not reset** (1.2.0): no reset seq, `contextUsage` untouched,
  scores 0 in `transcriptActivity` and `transcriptProse`. Behind a gateway a `/clear` is a cut
  (4.6.0: `smoke:restart codex clear` asserted the engine's reset and failed until it asserted the cut).
- **Unread counts what another party wrote** (2.9.0): a human's own `user_message` scores zero. The
  badge colour answers "is this waiting for me": grey while producing, accent once stopped or asking.
- **The emit must follow the subscriber fan-out** (2.0.0): appending seq n+1 from inside
  `SubagentTracker.observe` delivers it before seq n, and every reducer's `seq <= lastSeq` dedupe
  then drops the message that carried the tool call. A core test pins the order.

### Verification before a bump

- **Hold a bump for verification debt, then pay it** (0.17.0, 0.20.0, 2.14.0). Features proven only
  against a harness that authored every event (mock model, fake runner, fake `queryFn`) confirm the
  fold and say nothing about the real CLI's stream. 0.20.0 sat on master two days until the real
  codex binary ran and a client had a Clear control. Keep a "Not verified" list in the release entry.
- **Measure a feature's justification after shipping** (0.17.0): on-demand tool results cut 9 KB of
  3,101 KB (0.3%), not 68%, because the projection counted base64 screenshots as text. Image refs
  were the first rule measured on the wire before it was called finished (4,548 KB to 1,275 KB).
- **`pnpm smoke:restart` spawns its own gateway and port**, and carries its proof as a word the model
  is given before the restart and asked for after: a rebuilt session replays nothing, so nothing
  else separates rebuilt from resumed. A `/clear` is witnessed by a codeword the model must fail to
  recall, never by the context reading (a fresh codex thread already reads about 14k tokens).
- **Real-device and real-binary passes find what fakes cannot** (0.17.0 replay flicker, 0.18.0
  verification debt, 3.14.0 Android emulator passes). Free canaries (`smoke:codex --canary`) pin
  schema facts after every codex bump; paid smokes cover permission-path, control-request and
  process-contract changes.
- **A test harness can fake a failure** (2.2.1): `turn_completed` carries a session-keyed
  `collapseId`, so a real turn push replaces a test push. Push at an idle session, force-quit the app
  first, and confirm the seq that arrived (`smoke/README.md`).
- **Fixed sleeps are bugs** (3.3.0 `apps/demo` 10 ms sleep, 4.0.0 `idle()` helper, 4.1.0's five
  failed attempts, 2.3.0 `settle()`): poll for the state. 4.1.0 also found real bugs behind four of
  the flakes. A test that waits for a writer must wait for the writer's output, not its start
  (4.4.0 `transcript-cache.test.ts`). Tests must not depend on the host having `~/.claude` (4.0.0).
- **A vitest test budget beats the deadline written in the test** (2.14.0): `testTimeout: 20_000` is
  set in `vitest.config.ts` so `settles`' 15 s deadline is the one that governs.
- **Under a high load average, server PTY/socket timing cases and the sandbox memory-cap case fail
  and pass alone** (3.2.0, 3.4.0); rerun with `turbo run test --concurrency=1`. CI reruns them.
- **A green typecheck can be misleading about a WASM boundary** (2.7.1, 4.5.0): re-test the QuickJS
  pin with `pnpm smoke:sandbox`, never the unit tests alone.
- **Design hand-offs: derive the unit from the source image's pixel size and check built pixels**
  (2.2.0: Figma frames over a 1170x2532 screenshot placed at 585 units, so one unit is two thirds of
  a point and measurements shipped 1.5x too large).
- **CI's `android` job was red from before 4.4.0 to 4.5.0** and is not in the Publish gate; CI also
  caught a `cargo fmt` drift (4.3.0).

### Dependencies and tooling

- **QuickJS stays pinned at 0.31** with a dependabot `ignore` (2.7.1, held in 4.5.0 and 4.6.0): 0.32's
  async module drops the runtime before freeing host refs (INT32_MIN host ref on dispose;
  justjake/quickjs-emscripten#261). Variant and `quickjs-emscripten-core` must move in lockstep.
- **pnpm overrides live in `pnpm-workspace.yaml`**, not under a `pnpm` key in `package.json`, which
  pnpm 11 ignores with only a warning (0.17.0 dependency sweep, 3.11.1).
- **`minimumReleaseAge` is 0 and the exclude list is gone** (2.8.0): the lockfile verifier will not
  match codex's prerelease-shaped platform binaries (`0.155.1-darwin-arm64`), so a version landed
  once and every later install failed. `allowBuilds` remains the install-time guard; nothing gates a
  new SDK release.
- **Dependabot alerts ride on GitHub's dependency graph** (2.7.1): all 41 alerts were fictional
  because the graph was empty. Check the graph before triaging an alert backlog.
- **Keep one `zod` major across the workspace** (2.7.1): a split gave two `@silkweave/core`
  instances with unassignable `AdapterGenerator` types.
- **`ai` 7.0.140+ gave tsc "union too complex"** until two test helpers took `AiSdkRunnerConfig` (4.3.0).
- **Do not read a file relative to `import.meta.url` in an Astro page** (0.17.0, astro 5 to 7): the
  prerender runs from a bundled chunk. Import the JSON instead.
- **oxlint config must be `.oxlintrc.json`; `oxfmt-ignore` is never the answer** (1.0.0).
- **`pnpm fix:dashes` replaced the per-session dash sweep** (2.8.0): `lint-changed.mjs` scans a file
  whole. A global rewrite is safe because a source string and the test asserting on it move
  together. It does not cover `.gitignore` or `.vscodeignore`.
- **A pure-logic seam beats a hook render test** (0.18.0 `planAttach`/`shouldWriteParting`): no
  jsdom in a headless package. 3.0.0's open `ui` hook tests need the playground.
- **Bun hosts** (2.9.0, 3.10.0): node-pty never execs under Bun, so `loadPty` uses `Bun.spawn({
  terminal })`; `close()` is bounded by `CLOSE_DEADLINE_MS`; `registerHooks` is not imported by
  name. No engine launcher needs Node.

### Engines

- **Codex `turn/start`'s object-form sandbox policy is serde-defaulted field by field** (0.19.0): a
  bare `{type: 'workspaceWrite'}` reset `networkAccess` and `writableRoots` every turn. The runner
  reads `config/read { cwd }` once per child and echoes the block back; a free canary pins its four
  fields. Any field added to that object inherits the trap. Network policy stays the operator's.
- **Unsupported `turn/steer` is `-32600` with ``unknown variant `turn/steer` ``**, not `-32601`
  (2.8.0). Every rejection falls back to the queue path; the steer path feature-detects, so core's
  optional peer floor stays `~0.149.0`. Raise the peer ceiling with each codex pin.
- **Codex sub-agent signals** (0.18.0, 2.0.0, 2.8.0, 2.11.0, 2.12.0): a child thread's `turn/completed`
  ended the root's turn early; `turn/plan/updated` was missing from `THREAD_SCOPED_NOTIFICATIONS`;
  `SubAgentActivityKind` gained `completed` and nothing followed; agents that outlive the root turn
  need their own `ItemScope`; a nameless codex thread is an agent, so `SubagentInfo.isAgent` is the
  engine's word.
- **Codex catalog: re-extract from the binary, never by hand; hidden means dropped, not demoted**
  (1.4.0, 3.2.0, 3.15.0, 4.3.0). The operator's `~/.codex/models_cache.json` is the cross-check. Re-run
  the free canary on every bump: 1.1.0 found a new `functionCallOutput` variant, left unmapped on
  purpose (knowing about each variant is the goal, not mapping it). Diff `generate-ts` of both
  binaries for the delta (3.2.0: `thread/rollback` removed, `account/gatewayOAuth/*` never to be called).
- **Claude catalog is re-read live from `supportedModels()`** (1.1.0, 2.15.0, 3.2.0, 4.5.0): the wire
  id is not guessable from the display name and a wrong one fails as a silently unselectable row.
  Match through `resolvedModel`, never `value`. A row with no levels means no effort unless it says
  `supportsEffort: true`. A direct-API id (`claude-fable-5-1`, `claude-opus-5-5`) is unverified until
  run against a live key through the provider engine.
- **A new model needs a rate row on both platforms** (`protocol/src/pricing.ts` and the kit's
  `Pricing.swift`), `PRICING_AS_OF` moved on both, and `pricing.test.ts` walks both catalogs so an
  unpriceable model fails a test (3.2.0). Keep a dropped model's price row for old sessions.
- **`ANTHROPIC_API_KEY` in a gateway's environment silently kills claude turns** (0.18.0 verification):
  the CLI leaves the subscription, `plan_info` stops, and the turn never completes. Codex emits no
  `system_init`, so its first dormant record lands only on the post-turn status change. A swept engine
  store does not 404: the attach succeeds, the transcript is empty and the next turn is never answered.
- **`truncateResults` is replay-only** (0.18.0): a live row's marker is the renderer's display clip
  and pressing it touches no network; a reloaded row's is the wire truncation.
- **Clearing a codex session whose child is dead deletes its dormant record** (0.20.0), so it does not
  survive a restart. `EngineCapabilities.clearContext` is gated per engine; iOS had no Clear control.
- **Codex per-session MCP servers and tool filters** (3.12.0): the gateway refuses what an engine
  cannot honour (`toolFilters: 'all' | 'mcp' | 'none'`) instead of ignoring `allowedTools`. With
  `features.mcp_2026_07_28` codex opens with `server/discover`; a fake MCP server must answer unknown
  methods with `-32601` (4.5.0 `smoke:mcp-reconnect`).
- **Codex project config needs a trusted project** (0.19.0): a `default` (read-only) session leaves it
  untrusted and codex silently ignores `.codex/config.toml`; the transcript now says so.
- **`SessionInfo`-level facts follow the engine's own answer**: a woken codex session reports no
  checklist until its next plan update (2.0.0); a provider approval's `updatedInput` must also rewrite
  the history's `tool-call` part (2.3.0); an interrupted provider run denies its pending approvals
  (2.4.0); a policy-settled request is never offered to a client (3.8.2, byPolicy).
- **The profile guard reads the directory the engine actually uses** (2.6.0: a codex profile has
  `codexHome`, no `configDir`). Detection seeds the store on first launch rather than declaring
  (declared means immutable); a profile named `default` is implicit.
- **Account brokers are sanctioned exactly once each** (3.9.1 `claude setup-token`, 3.10.0 `codex
  login --device-auth`); `requireApiKey` refuses a token session (`apiKeySource: 'none'`).

### Server, shells and the host

- **Shell `!` mode and the `$` terminal have their own gate** (2.2.0, 2.14.0): a `!` command goes
  through no permission flow, so it does not ride on `hostFiles` or `allowedCwdRoots`. Refusals share
  one string so the surface is not an existence oracle. The shell REST read routes needed an operator
  gate of their own. The agent's shell tools are gated on the runner config, not the tool.
- **`process.kill(-pid)` reaches only the leader's group** (2.14.0): a `setsid` supervisor escapes it.
  `killProcessTrees` scans, SIGSTOPs, rescans to convergence, then SIGKILLs. `endReason: 'killed'`
  means signalled, not verified dead.
- **macOS discards a finished shell's unread pty output** about 600 ms after exit unless a process in
  the session has opened `/dev/tty` (2.14.0, only under zsh). Every `$` is spawned through
  `/bin/sh -c 'true <>/dev/tty ...; exec "$0" -c "$1"'`, which keeps the pid. Linux has a separate
  node-pty exit race (3.0.0, 3.0.1: the `artifact` block runs with `retry: 2`, a stopgap, not a fix;
  4.1.0 `drainingPty`).
- **PTY frames are ephemeral** (2.14.0): they never reach the event log, the reducer, the transcript
  cache or a parking snapshot; backpressure detaches at 4 MiB of `bufferedAmount`. `EventLog` keeps one
  event per `logCoalesceKey`, a strict subset of the replay rule.
- **Host Mode supervises the published CLI as a detached child** (2.5.0): `detached`, `unref`, log to a
  file not a pipe (a piped child dies with `EPIPE`); the port is the lock; Stop refuses a server VS Code
  did not start; every `workerdeck.host.*` key is `scope: "machine"`; the auth key travels in
  `WORKERDECK_AUTH_KEY`, never argv. Decode tailed logs through `StringDecoder`.
- **`Extension.extensionKind` is not "am I where the files are"** (2.5.0): use
  `env.remoteName !== undefined && extensionKind === UI`.
- **The extension spawns the CLI it finds** (2.6.0): `binaryPath`, then PATH, then npx, so reinstalling
  the `.vsix` moves the client and not the server. Point `workerdeck.host.binaryPath` at
  `packages/cli/build/cli.mjs` to test unreleased server code.
- **Local is a question about machines, not URLs** (2.14.0): `GET /meta` returns a `machineId` (opaque
  hash of hostname, platform, arch, home), operator-gated and optional.
  `apps/vscode/src/machine.ts` recomputes `server/src/lib/machine-id.ts` byte for byte; drift shows only
  as local files not opening natively. Never derive it by probing paths.
- **Dormant wake renumbers a session's seqs** (2.2.1, known defect): a notification that outlives a
  wake deep-links into a log that no longer exists. `TranscriptSeqIndex.note` wipes landmarks on any
  item-count shrink. Both shipped knowingly.
- **Replay holds are not completeness** (2.2.1): `ReplayHold` lifts on a 1.5 s stall, so `!replaying` can
  mean "shown early". A deep link places by `lastSeq >= session.lastSeq` and a jump into an incomplete
  transcript never pins.
- **Dev mode can differ from `pnpm start`** (0.18.0): `apps/embedded`'s `vite.config.ts` proxied `/v1`
  and `/api` but not `/trpc`, so Vite answered `index.html` with a 200 and every query parsed HTML.
- **No migrations or fallbacks before launch** (4.0.0, 4.1.0, 4.8.0): installs re-pair, reroll or
  convert once with an uncommitted tool kept in `_docs/`.

### Clients

- **Hosts must not infer what a panel reports** (0.21.0): `onSubagentChange` reports the framed
  sub-agent. Selection matches on gateway and session, never `sessionId` alone. Build metadata runs
  from present parts. A fixture must use the key the reader reads (`agentType`, not `name`). Lists own
  the inset, never the card (`w-full` plus `mx-1` overflowed).
- **A per-event write to observed state on a replay path costs a render per event** (0.17.0 iOS):
  1,692 ms to 126 ms once the replay hold's state became `@ObservationIgnored`. A drag must not rebuild
  the rail per touch event.
- **Typed keys beat strings** (0.17.0): a block's row key and its expansion key coincide for only two of
  five block shapes (`ExpansionKey`); `blockCalls` is the one walk of a block; `drawsResult` is false for
  a Task's own result. Regions paint under points, structurally.
- **Apple cannot decode an SVG from bytes** (0.17.0): a project icon the phone must show is a PNG. The
  gateway's icon route parses nothing, serves with `nosniff` and an attachment disposition, and must not
  gain a rasteriser (the cwd is agent-writable). SF Symbol names are validated at build time and again
  at runtime, because a wrong name renders nothing.
- **A SwiftUI navigation push cancels the covered view's `.task`** (0.18.0), so the takeover's attach
  lives on a claim count. `allowableMovement` cannot catch a stationary finger over a moving
  transcript (tap versus scroll, fixed in `TerminalRowCell`).
- **Refuse the shell `!` in `shouldChangeTextIn`** (2.2.0), because `textViewDidChangeSelection` fires
  before `textViewDidChange` and a cleared character is written straight back.
- **`SessionPanel.approvalPrompts` is a registry above the theme split** (2.3.0), with no fallback
  sentinel (`null`, `false` and `''` all render nothing). Its props carry the built-ins' callbacks
  (`interrupt?` included); `approval-prompts.test.ts` holds the assignability.
- **iOS has its own VT emulator** (2.14.0, `VTScreen`): the parser resumes across `feed` calls and wrap
  is deferred; redraws coalesce to 30 Hz.
- **A VS Code submenu's commands set the state they show** (2.12.0): commands written for a cycling
  button set the next state and were backwards as menu items. A submenu icon is static, so `when` is the
  only way the trigger follows state.
- **Chromium draws a frame per vsync while any animation runs** (4.1.1): looping animations pause under
  `data-motion-clock` and one interval advances them at about 12 fps (`ui`'s `motion-clock.ts`).
- **The terminal theme's user band declares its own `user-select` and `cursor`** (2.2.1); in the VS
  Code webview it was not selectable at all.
- **A composer must not decorate while typing** (1.0.0): the "rich-text paste" bug was input-event
  decoration; the composer is plain text (`markdown={false}`). IME Enter must not submit (2.3.0
  `isComposing`).
- **Delete a client's feature for symmetry only if it shares code** (0.16.0): iOS kept its own `lines`
  until the Swift terminal renderer existed.
- **`docs/GOTCHAS.md` headings are referenced by name** (2.9.0): trim claim by claim and leave headings
  unchanged. `docs/ROADMAP.md` was deleted (1.2.0) after its non-goals moved to `CONTRIBUTING.md`.

## Release ledger

Newest first. "Published" is the date and tag commit where the entry above recorded them; a dash means
it did not. Protocol is `PROTOCOL_VERSION` at the release (the relay wire is 2 from 4.0.0).

| Version | Published | Protocol | Highlights | Notes |
| --- | --- | --- | --- | --- |
| 4.8.0 | 2026-11-27, `cd14a527` | 2 | Remote mode, `workerdeck remote`, pair-link QR and `#pair=` links on every client | Mesh phase 1a; devices and editors re-pair; decks upgraded same day |
| 4.7.0 | 2026-11-25, `cfab85ee` | 2 | Gemini engine via `agy acp`, keep-awake shells, single-line session list | nine packages staged up to about four minutes |
| 4.6.0 | 2026-11-20, `36dae6b2` | 2 | `shell_propose` cards, `peers_reset`, SDK 0.3.328, codex 0.170, GPT-6.2 Sol | `engines.vscode ^1.146.0` |
| 4.5.0 | 2026-11-10, `fc5e7a0e` | 2 | Fable 5.2, per-account model lists, codex 0.167, every dependency at latest | quickjs held at 0.31; CI `android` job red |
| 4.4.0 | 2026-11-09, `60392d04` | 2 | Goals, lead attention, WS compression, native transcript cache, provider prompt cache | first tag failed Publish, tag moved to the fix |
| 4.3.0 | 2026-11-06, `b7e17fa5` | 2 | MCP self-heal (`mcp_reconnect`/`mcp_reload`), Agent Search, SDK 0.3.318, codex 0.166 | bump incident: lockfile install under a live gateway |
| 4.2.0 | 2026-11-04, `79da6f80` | 2 | Session list redesign (`ModelBadge`, `cardStatus`), transcript render perf | decks upgraded same day |
| 4.1.1 | 2026-11-03, `6afe7012` | 2 | Motion CPU fix: HTML-layer faces and the `ui` motion clock | patch |
| 4.1.0 | 2026-10-30, `7fef364e` | 2 | Agent faces replace avatars, exact models, step chips, native lists | first tag `9c9b4b36` never published (Publish failed 5 times); tag moved |
| 4.0.0 | 2026-10-22, `b4f50fa9` | 2 | One session record, conversations as cuts, protocol 2 and relay wire 2 | major; pre-4.0 state refused, one-off migration tool |
| 3.15.0 | 2026-10-20 | 1 | Agent Files, `fs/mkdir\|delete\|rename`, group fold and reorder, `instructionScope` | tag moved twice before Publish went green |
| 3.14.0 | 2026-10-19 | 1 | Agent conversations, Rust native core merged, Android added | iOS on the Rust core; Android not on a store |
| 3.13.0 | 2026-10-15 | 1 | Team Auto view and agent retirement | `refactor/rust` not in it |
| 3.12.1 | 2026-10-10 | 1 | Republish of 3.12.0, no code change | patch; 3.12.0's `core` stuck Validating |
| 3.12.0 | 2026-10-10 | 1 | Codex per-session MCP servers, honest tool filters | `core` hung Validating, superseded by 3.12.1 |
| 3.11.1 | 2026-10-10 | 1 | Codex 0.162.1, 13 of 15 advisories cleared by overrides | patch |
| 3.11.0 | 2026-10-10 | 1 | Owner stamps and rename, shell links, folding groups | |
| 3.10.0 | 2026-10-08 | 1 | Codex sign-in, setup-token expiry warning, Bun PTY | |
| 3.9.1 | 2026-10-08 | 1 | Profile accounts (`claude setup-token` broker), addressed thinking | carries 3.9.0 |
| 3.9.0 | never published | 1 | Same content as 3.9.1 | pushed tag; CI failed `pnpm lint` |
| 3.8.2 | 2026-10-07 | 1 | Policy-settled requests never offered to clients | patch |
| 3.8.1 | 2026-10-07 | 1 | Jobs-only bypass (`disableBypassPermissions: 'sessions'`) | carries 3.8.0 |
| 3.8.0 | never published | 1 | Same content as 3.8.1 | pushed tag; CI failed on a relay reload race |
| 3.7.0 | 2026-10-07 | 1 | Cross-gateway teams, owners, Private/Shared | upgrade the relay before gateways |
| 3.6.1 | 2026-10-06 | 1 | `set_status`, `change_avatar`, group badges | carries 3.6.0 |
| 3.6.0 | never published | 1 | Same content as 3.6.1 | pushed tag; CI failed on a dormant-record race |
| 3.5.0 | 2026-10-06 | 1 | Agents and teams as gateway records | |
| 3.4.0 | 2026-10-06 | 1 | Reasoning effort, engine sleep, agent `context_reset`, live tool rows | `relay status` now reads a unix socket |
| 3.3.0 | 2026-09-29 | 1 | Cross-gateway relay (`relay-client`, `relay`), custom session groups | two new packages hand-published first |
| 3.2.0 | 2026-09-29 | 1 | Claude catalog from `supportedModels()`, codex 0.158, GPT-6 Sol and Luna | `apps/demo` tour shipped, private |
| 3.1.0 | 2026-09-27 | 1 | Security and lifecycle sweep, `forkSession` | breaking items taken as a minor by choice; `smoke:push` unverified |
| 3.0.1 | not stated | 1 | 3.0.0 published: agent-driven shells, hover action bar, image viewer | registry goes 2.15.0 to 3.0.1 |
| 3.0.0 | never published | 1 | Same content as 3.0.1 | pushed tag; CI failed twice on `shells.test.ts` |
| 2.15.0 | not stated | 1 | Opus 5.5 catalog and rates, SDK 0.3.280 | |
| 2.14.0 | not stated | 1 | Shell sessions as real PTYs, agent `shell_read`, iOS VT emulator, `machineId` | merged 2026-09-23, held, then released |
| 2.13.0 | not stated | 1 | Host `instructions`, `create-vet` allowlist | |
| 2.12.0 | not stated | 1 | Sub-agent preference menu, codex sub-agents as agents | |
| 2.11.0 | not stated | 1 | Codex agents outlive the root turn, `TaskCreate` checklist, `shortcode`, cost basis | |
| 2.10.0 | not stated | 1 | VS Code sessions in editor tabs, per-model pricing on every engine | |
| 2.9.0 | not stated | 1 | Unread badge fix, file links open files, Bun-ready close | `web` staged about five minutes (2026-09-19); GOTCHAS cut 2730 to 2047 lines |
| 2.8.0 | not stated | 1 | Codex `turn/steer`, `fix:dashes` and the dash backlog retired | `minimumReleaseAge` set to 0 |
| 2.7.1 | not stated | 1 | First release published to the Marketplace by CI | fourth attempt went green; dependabot graph fixed |
| 2.7.0 | Marketplace listing by hand, 2026-09-16 | 1 | Window badge counts gateways | |
| 2.6.0 | not stated | 1 | First-run fixes: codex profile guard, store seeding, codex detection | |
| 2.5.0 | not stated | 1 | Host Mode, runtime Profiles editor and view | |
| 2.4.0 | not stated | 1 | Per-device notify allowlist, per-kind push collapse | |
| 2.3.0 | not stated | 1 | `approvalPrompts` seam, provider `updatedInput` fix, growing prompt fields | `protocol` package staged on publish (2026-09-14); first contributor PR |
| 2.2.1 | not stated | 1 | Deep link lands on its row, user band selectable | patch; two defects shipped knowingly |
| 2.2.0 | not stated | 1 | `!` shell mode, composer buttons on a thumb | |
| 2.1.0 | not stated | 1 | Catch-up setting gates the recap bar, hold deleted | minor despite removed exports |
| 2.0.0 | not stated | 1 | Tasks leave the session card, `SessionInfo.checklist` | major (`ui` exports removed) |
| 1.4.0 | not stated | 1 | GPT-6 Astra, codex 0.153.4 catalog re-extracted | |
| 1.3.0 | not stated | 1 | Tool titles, catch-up setting, iOS parity | |
| 1.2.0 | not stated | 1 | `context_compacted` marker for codex compaction | `ROADMAP.md` deleted |
| 1.1.0 | not stated | 1 | Fable 5.1 row, full dependency sweep, codex 0.151.0 | |
| 1.0.0 | not stated | 1 | The launch: protocol reset 7 to 1, client-parity matrix closed, oxfmt and `wd` plugin | major; protocol locked from here |
| 0.23.0 | not stated | 7 | Provider-engine consumer requests: per-call executors, `clientTools`, `shouldApprove` | |
| 0.22.0 | not stated | 7 | `fontSize` prop, `onLinkClick`, VS Code font setting | |
| 0.21.0 | not stated | 7 | One session card (`SessionItem`) for every client, Storybook | iOS not yet on it |
| 0.20.0 | not stated | 7 | In-place conversation clear on all three engines | sat unreleased two days (2026-08-24 to 08-26) |
| 0.19.0 | not stated | 7 | Codex "Approve for me" (`auto`), sandbox policy clobber fixed | codex pinned 0.149.0 |
| 0.18.0 | not stated | 7 | Codex sub-agent attribution, iOS takeover, verification debt paid 2026-08-20 | |
| 0.17.0 | not stated | 7 | Project identity on all clients, live-session persistence, visible sub-agents, native iOS terminal | absorbed the held-back work; `pnpm audit` 23 to 0 |
| 0.16.0 | not stated | 7 | Terminal theme adopted everywhere, `lines` variant deleted, plan meters | |
| 0.15.0 | not stated | 7 | Embedding seams: loud MCP failure, `createEngineSession({ tools })`, `apps/embedded` | contains 0.14.0's content |
| 0.14.0 | never published | 7 | Session scope, `hostCwd`, `sandboxedProviderProfile()`, `apps/embedded` | bumped, never tagged; do not publish |
| 0.13.0 | not stated | 7 | Cross-origin gateway auth, dashboard as four sections and a dialog | tagged and pushed |
| 0.12.0 | not stated | 7 | Extension navigation rebuilt, sessions-list view model in `protocol` | local tag was unpushed |
| 0.11.0 | not stated | 7 | VS Code extension, session rename, terminal transcript, Iso Deck mark | `.vsix` reported 0.10.0 (bump skipped `apps/vscode`) |
| 0.10.0 | not stated | 7 | Codex skills and generated images, MCP panel, session workspace | local-only tag published by accident via `--tags`, 2026-09-02, moving `latest` backwards |
| 0.9.0 | not stated | 7 | Protocol 7, codex engine, session-runner parity | absorbed never-published 0.8.0 |
| 0.8.0 | never published | 7 | Content folded into 0.9.0 | absorbed into 0.9.0 |
