# Worktrees

A worktree is another checkout of the same Git repository, with its own files and index.
WorkerDeck observes Git's worktree list. Agents create worktrees with Git in their shells;
there is no required branch prefix, registry or setup script.

## Project identity

The repository's main checkout is the **primary** worktree. A linked worktree with a
`.workerdeck.json` inside it belongs to the same project as the primary: its project root,
key and accent map to the primary. The name and icon come from the marker found in the linked
worktree. A marker in a subfolder keeps that relative position when mapped to the primary.
Session paths are displayed relative to the corresponding directory in their own worktree.
A linked worktree with no marker of its own reads the primary's marker at the same relative path
(nearest first), so a `.workerdeck.json` written in the primary and not committed yet still gives
every linked worktree its project. Until it is committed, that file shows the primary as having untracked files in
the worktree inventory.

The nearest marker still wins. No marker means no project and no worktree inventory. A marker
**above** the repository (for example `/work/.workerdeck.json` above `/work/deck`) is not on a central worktree's
ancestor path, so that central checkout gets no project. Keep the marker inside the repository
when linked worktrees should share its identity. A submodule's `.git` file alone does not make
it a linked worktree. Worktrees of bare repositories and `--separate-git-dir` layouts do not
map to a primary; they retain their existing identity.

Saved project filters, folds and heading order that used a linked worktree's former project root
must be re-added for the shared project; those stored keys are not migrated. Starting a new
agent from a project header uses the primary checkout.

## What the inventory shows

Web and VS Code roll the worktree list out under every project heading whose sessions are in a Git
repository: the heading's branch action toggles slim rows (name, branch, status marks; path, full status and
homes in a tooltip, a refresh on the primary row), and which headings are open is kept in the view config
(`openWorktrees`). In VS Code, clicking a row points the Files view and Go to File at the project's
folder in that worktree; selecting an agent points them at its own worktree again. With only the primary checkout, the rollout shows just that row. A chip
identifies sessions in a linked worktree. iOS and Android share the project grouping but
have no worktree inventory or removal UI. The project must sit inside the main worktree Git
lists; a project outside it, like an unknown project, returns 404.

The inventory includes every worktree Git lists, regardless of its creator or branch name:

- Path, primary or linked, branch or detached HEAD, lock reason and prunable state.
- Dirty and untracked state, plus ahead/behind counts when an upstream exists.
- Whether HEAD is contained in the primary worktree's current HEAD, labelled **in primary**.
- Home sessions and agents, including live sessions without an agent name, dormant agents,
  and running shells whose cwd is inside the worktree.

A stored agent's home comes from its session record's cwd, falling back to its configured
cwd only when no record exists.
The inventory is computed on request with a short cache. It never fetches, so ahead/behind
counts use the locally known upstream. **Unknown** means the gateway could not read a status
or determine containment, for example because a checkout is missing, HEAD is unborn, or Git
failed or timed out. Unknown never means clean or merged.

## Create and prepare a worktree

Run from the repository, replacing `<repo>` with the primary checkout's folder name and
`<name>` with a short task name:

```sh
git worktree add -b wd/<name> ~/.workerdeck/worktrees/<repo>/<name>
```

A gateway started with `allowedCwdRoots` (`--cwd-root`) also accepts a session cwd inside a linked worktree
whose main worktree lies inside one of those roots, so the central directory needs no root of its own.
The host file routes (Files view, @-mentions, and the write routes when `--fs-write` is on) follow the same rule. A worktree of a repository outside the roots
stays refused.

`wd/` is only a branch prefix. It makes agent branches recognisable and lets
`git branch --list 'wd/*'` find leftovers; the inventory does not depend on it.
Never put a worktree inside the repository: tree walkers and Claude Code's upward instruction
walk can cross into the surrounding checkout.

Relative references to sibling repositories, such as `../other` or `file:../x`, may break in
the central directory. For those projects, use a sibling folder outside the repository with
the expected relative layout instead.

A new worktree contains tracked files, not the primary's local setup. The agent prepares the
checkout in its shell:

- Install dependencies and copy only the ignored files the task needs. In WorkerDeck these
  can include `_docs/` and `apps/ios/.deploy.env`. Preserve private files as private files;
  do not commit them as part of setup.
- Check `.claude/settings.local.json`; without the local settings, permissions may differ.
- Claude Code approvals are per path. Trust, `.mcp.json` and external instruction includes
  may need approval for the new checkout. Codex inherits trust from the main repository.
- Never point `CARGO_TARGET_DIR` into a worktree. Its build cache must not depend on a checkout
  that can be removed.

## Share a worktree or move an agent

Several agents can work in one worktree. Split work by area and commit only your own paths.
They share the working files and index, so coordinate before touching the same files.
`git stash` affects the checkout as a whole, not just one agent's edits; coordinate before
stashing anyone's work. The stash stack is shared across the repository's worktrees.

To move an agent's home, choose **New conversation** with the new cwd. Changing directory in
a shell does not move the agent's home. A dormant agent, or one in an archived project, whose home remains in a
worktree still prevents that worktree from being removed.

## Clean up after merge

The primary checkout stays on `master`: it is what the everyday gateway and the local VS Code
extension build from, so feature work always goes in a worktree. Once a worktree's work is on
`master` (or merged into the long-lived branch it feeds), remove the worktree and delete its
branch at wrapup. Check with `git cherry master <branch>`: no `+` lines means every change is
already on `master`, even when a rebase or a separate fix landed it under another hash, which
`--is-ancestor` misses. Each worktree builds its own `node_modules` and Rust `target/`, so
finished worktrees left behind are what fills the disk.

## Remove a worktree

Removal is a human action in a client, one worktree at a time. It removes the checkout with
`git worktree remove`, never `--force`, and keeps its branch, if it has one. Before removal,
the confirmation shows ignored files that will be deleted, the count of commits in
`<primary HEAD>..HEAD`, the branch kept when present, and the warning that agents on other
gateways are not shown. An unreadable commit count is omitted, not reported as zero.
Review ignored files carefully: `_docs/` can contain work that Git does not preserve. If the
gateway cannot read the ignored-file list, removal refuses with `unreadable`; an empty list
never stands in for a failed read. Files marked assume-unchanged or skip-worktree are invisible
to Git's status and are removed with the checkout.

Removal refuses a primary, locked or prunable worktree; dirty or untracked files; an unreadable
status; or a HEAD contained in no ref. It also refuses any local home session or agent (live,
dormant or in an archived project), or any running shell inside the worktree. A clean branch with commits
not in the primary can be removed because the branch survives. Git can still refuse removal,
for example for submodules or a concurrent change; that failure is reported instead of forced.
Removal has its own 10-minute timeout; Git reads have a 10-second timeout.

The gateway disables Git hooks, the filesystem monitor and filter drivers defined in the
repository's local or worktree config, including files included from those scopes. The
operator's system, global and command config remain trusted, including global `includeIf`
settings and a globally configured git-lfs. Status always includes normal untracked-file
reporting, even when repository settings hide untracked files, so removal cannot rely on that
setting to treat them as absent.
Status ignores submodules: a dirty submodule does not mark the worktree dirty in the inventory.
Git refuses to remove a worktree containing submodules, and removal reports that refusal.

A prunable entry refers to a checkout Git can no longer find. Inspect it and clear stale
entries with `git worktree prune` in a shell. For a locked checkout, identify who locked it
and confirm the lock is no longer needed before `git worktree unlock <path>`: Claude Code
locks its live sub-agent worktrees.

Other gateways' agents are not checked or locked. Coordinate with anyone sharing the repository
before removal. To restore a checkout from its retained branch, use Git in a shell:

```sh
git worktree add <path> <branch>
```
