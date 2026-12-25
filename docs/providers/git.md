# Git quirks (GIT-)

Harvested in M0.7 from Mythra Code 1.x's worktree, checkpoint, inspection and publishing code. 2.0's
`packages/git` takes snapshots with a temporary index and private refs, never touching `HEAD`, the
user's index or ignored files, and manages worktrees per attempt (PLAN section 2, "Files, checks and Git").

Sources:

- **1.x** is `m17h/Mythra-Code` at `a50aedc` (Release 1.37.3). Paths are relative to `src-tauri/src`
  unless they start with `src/` or `docs/`. Commit hashes refer to its history.

Code that handles one of these cites it as `// quirk: GIT-NNN`.

---

### GIT-001 — Snapshot with a *fresh* temporary index; a stat-cache shortcut misses edits
- Status: active
- Seen in: 1.x (`c2a8eaa` added the shortcut, `65cbe65` reverted it)
- Symptom: To speed snapshots up (1.2 s → 35 ms on 3,000 files), 1.x seeded the temporary index from a copy
  of the real index so `add -A` could skip unchanged files by stat data. It missed same-size rewrites
  whose mtime was restored, so restore and apply overwrote an edit made after the safety checkpoint.
- Handling: `GIT_INDEX_FILE=<temp>` → `git read-tree HEAD` (or `--empty` on an unborn branch) →
  `git add -A -- .` → `git write-tree`, then `commit-tree` and `update-ref` under a private namespace.
  Accept the hashing cost; make it cheaper only with a proof that covers restored mtimes. Delete the temp
  index and its `.lock` afterwards. While the user's index is byte for byte what it was at a capture
  with nothing staged, and HEAD has the same tree, its tree isn't written again; and one `read-tree` result
  serves every capture that starts from the same tree, in any worktree of the repository (`clean-index.ts`):
  it holds no stat data, so every file is still hashed. `add` runs with `-v`, which names each entry it sets
  or removes: when it names none, the tree is the one the index was filled from, without a `write-tree`.
  Otherwise the tree's id is worked out from the index (`treeOfIndex`), and `write-tree` runs only when the
  repository doesn't have that tree, or the index holds something the reader leaves to Git.
- Proof: Git safety test on a temp repo: snapshot, rewrite a file with the same size and restore its mtime
  with `utimes`, snapshot again → trees differ. `packages/git/src/snapshots.test.ts`, "sees what's staged
  when HEAD moves under an index that stays the same".
- Last known versions: Git 2.4x, 1.x 1.37.3
- Removal condition: Never, unless a faster path passes that test.
- Source: project_git.rs:533-557 (`current_worktree_tree`), :559-600 (`capture_checkpoint_snapshot`);
  commits `c2a8eaa`, `65cbe65`

### GIT-002 — A repository's `core.fsmonitor` names a program, so a read can run code
- Status: active
- Seen in: 1.x
- Symptom: `git status` in an untrusted repository executes the configured fsmonitor hook. Diff drivers,
  textconv filters, external diff, `core.pager` and signature checks run programs too.
- Handling: Every read passes `-c core.fsmonitor=false`, `--no-optional-locks`, `--no-pager`,
  `-c color.ui=false`, `--literal-pathspecs`; `diff`/`show`/`log` also get `--no-ext-diff --no-textconv`.
  1.x's strictest path (remote reads) went further: `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL`/`SYSTEM`
  pointed at `NUL`, `core.untrackedCache=false`, `diff.external=`, `log.showSignature=false`,
  `core.pager=cat`, `GIT_NO_LAZY_FETCH=1`, `GIT_ATTR_NOSYSTEM=1`, and a private metadata snapshot with no
  filter, credential or include config.
- Proof: temp repo with `core.fsmonitor` set to a script that writes a marker file; every engine read
  leaves no marker.
- Last known versions: Git 2.4x
- Removal condition: Never.
- Source: git_workspace.rs:402-405, :956-958; git_inspection.rs:93-101; remote/safe_git.rs:1-5, :78-110,
  :202-210; project_git.rs:1089-1092

### GIT-003 — Inherited `GIT_*` variables redirect every command
- Status: active
- Seen in: 1.x
- Symptom: The engine can inherit `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`, `GIT_INDEX_FILE` (for
  example when started from a Git hook or another tool), plus `GIT_CONFIG*`, `GIT_OBJECT_DIRECTORY`,
  `GIT_ALTERNATE_OBJECT_DIRECTORIES`, `GIT_CEILING_DIRECTORIES`. Commands then act on a different
  repository or index.
- Handling: Remove all of those from every Git child, set the ones Mythra needs explicitly (only
  `GIT_INDEX_FILE` for snapshots). For repository discovery during init also set
  `GIT_DISCOVERY_ACROSS_FILESYSTEM=1` and `LC_ALL=C`/`LANG=C` so the "not a git repository" message is
  stable.
- Proof: Git safety test run with `GIT_DIR` pointing at another temp repo in the environment.
- Last known versions: Git 2.4x
- Removal condition: Never.
- Source: project_git.rs:266-281 (`git_command_for`); git_workspace.rs:1886-1899;
  remote/safe_git.rs:82-95

### GIT-004 — Credential prompts hang a GUI app
- Status: active
- Seen in: 1.x
- Symptom: A network Git command (fetch, push) waits on a terminal or Git Credential Manager prompt that
  nobody can see.
- Handling: Every network command runs through `runNetwork`, which sets `GIT_TERMINAL_PROMPT=0`,
  `GCM_INTERACTIVE=Never` and an empty `GIT_ASKPASS`. Bound the command by a deadline and kill its tree
  (credential helpers are descendants).
- Proof: fixture remote over a local `http` server that returns 401; the push fails fast with a clear error.
- Last known versions: Git 2.4x, GCM 2.x
- Removal condition: Never.
- Source: git_workspace.rs:1900-1906; remote/safe_git.rs:104-105; git_publish.rs:515-517

### GIT-005 — Hooks change state after Git has already succeeded (or "failed")
- Status: active
- Seen in: 1.x
- Symptom: Git updates `HEAD` before `post-commit` runs, so a hook timeout reports failure after the commit
  was saved. A `post-commit` or `post-checkout` hook can switch branches. A checkout hook can fail after
  `HEAD` moved.
- Handling: After commit or checkout, read `HEAD` and the branch again instead of trusting the exit code.
  Don't hand the post-hook checkout to a follow-up push or merge; merge only into the branch that was
  requested. Report "saved, but the hook failed" honestly.
- Proof: temp repo with a `post-commit` hook that exits 1 and one that runs `git switch`; Keep records the
  real commit and refuses to continue on the switched branch.
- Last known versions: Git 2.4x
- Removal condition: Never.
- Source: git_workspace.rs:1292-1306, :2468-2480

### GIT-006 — Kill Git on timeout without leaving `index.lock`, but let successful hooks' work live
- Status: active
- Seen in: 1.x
- Symptom: Killing Git hard leaves `.git/index.lock` and blocks the user's next Git command. Hooks and
  filters start descendants that survive a plain kill. A kill-on-close Job Object would also kill
  background work a *successful* hook intentionally started.
- Handling: Unix: SIGTERM the process group first so Git's handler removes its lock, then SIGKILL. Windows:
  Job Object without kill-on-close; terminate the job only on timeout or abort. (See PLATFORM-003.)
- Proof: Git safety test: a `pre-commit` hook that sleeps; timeout → no `index.lock`, no surviving
  descendants.
- Last known versions: Git 2.4x
- Removal condition: Never.
- Source: git_workspace.rs:1499-1556, :1636-1656

### GIT-007 — Porcelain status must be parsed as raw NUL-delimited bytes
- Status: active
- Seen in: 1.x
- Symptom: Trimming output corrupts `status --porcelain=v1`: an unstaged tracked entry starts with a space,
  and paths can end in spaces or contain newlines. Some filenames aren't valid UTF-8.
- Handling: Use `-z`, keep raw bytes, split on NUL, never trim. Remove exactly one trailing terminator
  from single-value outputs. Keep counts exact even for names that can't be shown.
- Proof: temp repo with files named ` lead`, `trail `, `new\nline` and an invalid-UTF-8 name (Unix).
- Last known versions: Git 2.4x
- Removal condition: Never.
- Source: git_workspace.rs:399-405, :436-437; git_inspection.rs:142

### GIT-008 — Linked worktrees share one repository: lock by the common dir
- Status: active
- Seen in: 1.x; 2.0 (M1.9's kill tests, 2026-12-21), Git 2.53.0.windows.1
- Symptom: Two worktrees of one repository write the same refs, packed-refs and config. Locking per
  worktree path lets two mutations race. In 2.0, making several at once (a parent's parallel
  sub-agents, or a restart that makes them again) failed about once in 1,000 on a busy PC: `could not
  open '.git/worktrees/<id>/gitdir' for writing`, where `worktree prune` had deleted what another
  `worktree add` had just begun, or `failed to read .git/worktrees/<id>/commondir`, where a command read
  one that was half gone. That thread then had no worktree, and its first message wasn't sent.
- Handling: Making, listing, clearing and removing worktrees runs one at a time per repository
  (`inRepoLane`), keyed by the canonical `git rev-parse --git-common-dir`, after normalizing verbatim
  prefixes (PLATFORM-009). Moving a user's branch (Land, a plan item's tick) goes through
  `packages/core/src/land/branch.ts`, one move at a time per common dir too: a project folder no thread
  uses has no lease, and of two moves there at once, the one that loses would put the winner's files
  back. Keep needs no lane: it moves its own branch, and Git locks a ref while it writes it. The lease
  rule in PLAN (one writer per physical checkout) is separate and still needed. Not covered: a
  `git worktree` command that an agent or the user runs at that very moment.
- Proof: `packages/git/src/worktrees.test.ts`, "works on the worktrees of one repository one at a time,
  whichever checkout asks". A tick clicked twice makes one commit, with the folder at it
  (`apps/engine/src/features/plans.test.ts`).
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Never.
- Source: git_workspace.rs:164-185 (`repository_lock`); project_git.rs:952; `packages/git/src/repo-lane.ts`

### GIT-009 — Worktree paths: no `\\?\`, and a gone folder's registration goes first
- Status: active
- Seen in: 1.x
- Symptom: `git worktree add` can't read a `\\?\` path. A worktree folder deleted outside Mythra leaves a
  registration that blocks re-adding its branch ("already checked out").
- Handling: Pass normal drive/UNC paths (PLATFORM-009). Before a new worktree, drop the
  registration of one of Mythra's own on the same branch whose folder is gone, by its path. Never a plain
  `git worktree prune`: it also drops the user's own worktree on a drive that isn't connected, and Git can't use
  that folder afterwards ("not a git repository"). Registrations that aren't whole go with `prune --expire=3.months.ago`,
  which leaves the others as Git's own `gc` does. Create worktrees under a short app-data path (PLAN: short paths on
  Windows); 1.x used `<app data>\worktrees\<project-slug>\<slug>-<suffix>`.
- Proof: Git safety test: create worktree, delete its folder by hand, re-create → succeeds. "keeps the user's own
  worktree whose folder isn't there now" in `packages/git/src/worktrees.test.ts`.
- Last known versions: Git 2.4x
- Removal condition: Never.
- Source: project_git.rs:1480-1499, :1620-1632

### GIT-010 — Windows long paths aren't handled anywhere in 1.x
- Status: active (verified on Windows 11, 2026-12-19)
- Seen in: none (absence noted during the harvest)
- Symptom: Expected: worktrees under `%LOCALAPPDATA%\…` plus deep `node_modules` exceed `MAX_PATH` (260);
  Git for Windows fails unless `core.longpaths=true`, and some tools fail regardless.
- Handling: Keep the worktree root short (e.g. `%LOCALAPPDATA%\Mythra\wt\<6-char id>`), and pass
  `-c core.longpaths=true` to Git for worktree operations on Windows. Verify on the PC.
- Proof: Windows Git fixture creating a worktree of a repo with a 250-character path.
- Last known versions: none
- Removal condition: Verified unnecessary on the PC.
- Source: none in 1.x (grep for `longpaths`/`MAX_PATH` finds nothing); PLAN section 2 "short paths on
  Windows"

### GIT-011 — Ignored files: snapshots exclude them, and restore must never overwrite them
- Status: active
- Seen in: 1.x
- Symptom: `git clean` or a naive restore deletes ignored neighbours inside untracked folders. A file
  absent from the safety tree but present on disk is ignored under current rules, and overwriting it
  isn't recoverable. An ignored symlink can redirect writes outside the project. `git checkout-index -f`
  removes a whole folder, ignored files included, that stands where a file goes back.
- Handling: Restore removes only paths listed in a verified safety tree (taken just before), never via
  `git clean`. Re-verify the source immediately before writing (an editor may have changed it). Check for
  symlinks right before checkout. 2.0's in-place restore (`restorePaths`, Undo this turn) re-hashes the
  listed paths against the safety tree, and refuses a link or junction above a path, a file in the way
  of a folder, or a folder in the way that holds anything it doesn't remove.
- Proof: Git safety test with `build/` ignored inside an untracked folder and an ignored symlink to
  `../outside`; restore leaves both untouched. 2.0: `packages/git/src/restore-paths.test.ts`.
- Last known versions: Git 2.4x
- Removal condition: Never.
- Source: project_git.rs:640-660, :754-810

### GIT-012 — Index edge cases when unstaging or restoring single files
- Status: active
- Seen in: 1.x
- Symptom: A rename in the index is a deletion plus an addition; resetting only the shown name leaves half
  staged. A copy keeps its source. A staged deletion can be followed by a new untracked file at the same
  path, which restoring `HEAD` would overwrite. Git status paths use forward slashes; another spelling
  bypasses rename pairing.
- Handling: Reset both endpoints of a rename; don't touch a copy's source; refuse to restore over an
  untracked file at a staged-deletion path; keep Git's exact path spelling.
- Proof: Git safety tests for each case.
- Last known versions: Git 2.4x
- Removal condition: Never.
- Source: git_workspace.rs:568-610, :643-645, :803-806, :1129-1131, :1194-1196

### GIT-013 — Symlinks: restore the link, never read through it
- Status: active
- Seen in: 1.x
- Symptom: Reading through a tracked symlink can expose a file outside the repository; a link replaced
  after inspection can redirect a read.
- Handling: Let Git restore the link itself. When reading file contents for diffs, open relative to an
  anchored parent without following links (`O_NOFOLLOW`/`openat` on Unix, reparse-point flags on
  Windows); `readlink` reads only link text.
- Proof: Git safety test with a tracked link to `/etc/passwd` (Unix) or `C:\Windows\win.ini`.
- Last known versions: Git 2.4x
- Removal condition: Never.
- Source: git_workspace.rs:686-688; git_inspection.rs:438-460, :578-580, :643-645

### GIT-014 — `remote get-url` expands `insteadOf`; read the configured URL
- Status: active
- Seen in: 1.x
- Symptom: `git remote get-url` applies `url.*.insteadOf`, which can turn a verified GitHub URL into a
  credential-helper or local transport URL.
- Handling: Read `remote.<name>.url` from config to identify the remote; let Git apply rewrites only when it
  actually connects.
- Proof: temp repo with `insteadOf` rewriting `https://github.com/` to a local path; identity stays GitHub.
- Last known versions: Git 2.4x
- Removal condition: Never.
- Source: git_workspace.rs:1409-1411

### GIT-015 — Push with an exact lease, never `--force`; a timed-out push may have landed
- Status: active
- Seen in: 1.x
- Symptom: A remote ref can move during review. A push can reach GitHub and then time out locally. An
  explicit-URL push doesn't update tracking refs. A symbolic ref added after the check can redirect the
  update.
- Handling: Verify fast-forward ancestry, then push with `--force-with-lease=<ref>:<exact old oid>`
  (never bare `--force` or an unqualified lease). After a timeout, check whether the remote has the
  intended object and treat that as success. Record the published object in the effective fetch mapping
  only if no newer observation exists. Revalidate the whole snapshot under the mutation lock before any
  network process.
  Git LFS files go up first (GIT-041), and Mythra's pushes run no hooks (`--no-verify`).
- Proof: Git safety test against a local bare remote: concurrent push between check and push → lease
  refusal; simulated timeout after landing → reported as published.
- Last known versions: Git 2.4x
- Removal condition: Never.
- Source: git_publish.rs:1-8, :345-372, :438-475, :637-660

### GIT-016 — Fetch-then-merge: merge the exact object, not `FETCH_HEAD`
- Status: active
- Seen in: 1.x
- Symptom: A fetch can outlive the visible checkout or its remote settings; `FETCH_HEAD` can be rewritten
  by a concurrent fetch; following a symbolic name can merge another branch.
- Handling: Fetch into a uniquely named temporary ref with an exact expected old value, merge only that
  object, then re-verify the source branch and commit before changing the checkout. Clean up the temp
  ref by name and old value. Its name says when it was made: one that an engine left when it was ended goes
  with old snapshots once it's an hour old, or it would keep its commits for good.
- Proof: `packages/git/src/land.test.ts`, "pushes once with an exact lease; a second push expecting no branch is
  refused" (the fetch, a branch that isn't there, and a ref left behind).
- Last known versions: Git 2.4x
- Removal condition: Never.
- Source: git_workspace.rs:2372-2440

### GIT-017 — `ort` can overwrite ignored files during a merge
- Status: active
- Seen in: 1.x
- Symptom: The `ort` strategy derives new destinations from directory renames and can overwrite ignored
  files even with `--no-overwrite-ignore`.
- Handling: Before Land, compute the merge tree without touching the checkout (`git merge-tree`) and inspect
  its destinations against ignored paths; refuse custom strategies or extra merge options you can't
  preview. Abort on conflict (PLAN).
- Proof: Git safety test: incoming directory rename onto a folder holding an ignored `.env`.
- Last known versions: Git 2.4x
- Removal condition: Git honours `--no-overwrite-ignore` for rename-derived paths.
- Source: project_git.rs:1836-1900

### GIT-018 — Commits need an identity even when the user has none configured
- Status: active
- Seen in: 1.x
- Symptom: A fresh machine or a new repo has no `user.name`/`user.email`; `commit` and `commit-tree` fail.
  Writing a global or repo identity changes the user's config.
- Handling: Snapshot commits use a command-local identity (`GIT_AUTHOR_*`/`GIT_COMMITTER_*` env). Keep
  commits use the user's identity when complete, otherwise a command-local one, never written to config.
  The one exception is a repository Mythra just made for a new project: when Git finds no identity (`git var`
  with `user.useConfigOnly`) and Mythra is signed in to GitHub, what's missing goes into that repository's own
  config, the account's name (else its login) and `<id>+<login>@users.noreply.github.com`. Never the global
  config, never a repository that was there before: there the account's identity is passed for the one commit
  the user asks for.
- Proof: Git safety test with `HOME` pointed at an empty folder; `apps/engine/src/features/github.test.ts`,
  "gives a project it makes the account's identity, and touches no other config".
- Last known versions: Git 2.4x
- Removal condition: Never.
- Source: project_git.rs:570-580, :1956-1960; git_workspace.rs:1268-1271

### GIT-019 — Initialising a repository: empty template, never repair, never remove
- Status: active
- Seen in: 1.x
- Symptom: `git init` copies template hooks; a malformed `.git` can be reported as "not a repository" and
  "repaired" into a nested repo; another process can init the same folder concurrently. `git init` makes no
  commit, so a worktree can't start there ("No such commit: HEAD"), and neither can one in any repository
  whose branch has no commit yet.
- Handling: Init only for a folder in no repository, when the user adds it or asks (GIT-044), with `--template=` (empty) and on `main`. A
  folder with a `.git` Git can't read is left alone, and the project stays a plain folder. A new, empty project gets an empty first commit as
  the user, or with the GitHub account's identity when Git has none (GIT-018) (`mktree`, `commit-tree`, `update-ref`: no hook runs), with `user.useConfigOnly` so Git doesn't guess
  an identity; without one there's no commit and the project is still made. `Project.hasCommit` says whether
  HEAD has a commit: while it doesn't, the engine watches the Git folder and reads HEAD again when a branch
  moves, and it's also read when the engine starts, the folder is added and a thread starts. A plain folder is watched for a `.git` the same way. Without a commit, a
  new thread works in the project folder (a notice says so if it asked for a worktree), and so does a thread an
  agent launches, in its launcher's folder, unless it asked for a worktree. What needs a copy is refused before
  anything is made: an agent's own request for a worktree, a hand-off to one, plan items, and another attempt
  at a task that started then. Detect with
  `rev-parse --absolute-git-dir` (handles bare repos and linked worktrees). Keep any `.git` marker as
  found. Reserve the metadata folder atomically; never delete a partial init.
- Proof: Git safety test with a dangling `.git` file; `packages/core/src/engine/project-create.test.ts`, "gives
  a new project's first thread a worktree" and "works in the project folder, and says so, while there's no
  commit" (also that `hasCommit` turns true by itself) and "offers no copy of a repository without commits";
  `apps/engine/src/mcp/followups.test.ts`, "copies nothing while the repository has no commit".
- Last known versions: Git 2.4x
- Removal condition: Never.
- Source: project_git.rs:1302-1400; git_workspace.rs:1800-1802; commit `df3eb06`

### GIT-020 — Git LFS and other filters need their own PATH
- Status: active
- Seen in: 1.x (`571f1de`)
- Symptom: A GUI-launched app finds `git` but not `git-lfs`; `add -A` in a snapshot fails on LFS-tracked
  files with a filter error.
- Handling: See PLATFORM-005; the snapshot runs with the same enriched PATH as everything else.
- Proof: covered by the PLATFORM-005 fixture plus a repo with an LFS filter configured.
- Last known versions: git-lfs 3.x
- Removal condition: Never.
- Source: project_git.rs:164-216; commit `571f1de`

### GIT-021 — Deleting a branch must be bound to the approved tip
- Status: active
- Seen in: 1.x
- Symptom: A branch can advance between approval and deletion; Git also protects branches owned by a
  rebase or bisect in another worktree.
- Handling: Delete with `update-ref -d refs/heads/<b> <approved oid>` in one transaction, no force retry.
  Let Git's own worktree protection stand. Match `git branch -d` merge rules (upstream authoritative).
- Proof: Git safety test: branch advanced after approval → deletion refused.
- Last known versions: Git 2.4x
- Removal condition: Never.
- Source: project_git.rs:2161-2200, :2269-2275, :2474-2480

### GIT-022 — Private refs namespace from 1.x
- Status: active (importer only)
- Seen in: 1.x
- Symptom: 1.x stored checkpoints at `refs/openkiwi/checkpoints/<id>/{before,after}` in the user's
  repositories. They pin objects and survive uninstall.
- Handling: 2.0 uses its own namespace (e.g. `refs/mythra/…`) with GC and a disk budget (PLAN). The 1.x
  importer may read `refs/openkiwi/*`; offer to delete them, never delete them silently.
- Proof: importer fixture with a repo holding 1.x checkpoint refs.
- Last known versions: 1.x 1.37.3
- Removal condition: When 1.x import is dropped.
- Source: project_git.rs:156-162 (`checkpoint_ref`)

### GIT-023 — Read-only callers must not count a mutation's failed refresh as failure
- Status: active
- Seen in: 1.x
- Symptom: After a successful mutation, a bounded status refresh can time out; reporting the mutation as
  failed invites a duplicate.
- Handling: Separate "the change happened" from "the refreshed view loaded". A timeout or overflow in a
  probe is never "absent" either.
- Proof: unit test with a slow status read after a successful commit.
- Last known versions: 1.x 1.37.3
- Removal condition: Never.
- Source: git_workspace.rs:491-493; project_git.rs:388-389

### GIT-024 — Repository config that changes line endings and case affects snapshots
- Status: active (verified on Windows 11, 2026-12-19)
- Seen in: 1.x (remote metadata copied these keys)
- Symptom: `core.autocrlf`, `core.eol`, `core.ignorecase`, `core.filemode`, `core.symlinks`,
  sparse-checkout and `index.sparse` change what `add -A` writes and what counts as modified. 1.x's
  remote snapshot deliberately carried exactly these keys.
- Handling: Snapshots must run with the repository's own values for these keys (don't override them), so
  a snapshot matches what the user's Git sees. Cover Windows `autocrlf=true` in the safety tests.
  In a sparse checkout `add -A` refuses a new file outside the chosen folders, and with `--sparse` it takes every
  file that was left out for deleted. So a snapshot first marks what the user's index has marked, then uses
  `--sparse`; a restore resets the index with `read-tree --reset`, which keeps the marks, and writes the new files
  from outside by name (`packages/git/src/sparse.ts`).
  `core.safecrlf` is the exception: `true` makes `git add` refuse a file whose line endings Git would change, which
  is right for a commit but would stop a snapshot or an undo, so there it's off for that one command.
- Proof: Git safety test on Windows with `core.autocrlf=true` and a CRLF file: snapshot, no edit, snapshot
  again → identical trees, and no spurious diff. "keeps what a sparse checkout leaves out, takes along what's new
  outside it, and restores both" in `packages/git/src/snapshots.test.ts`.
- Last known versions: Git 2.4x
- Removal condition: Verified on the PC.
- Source: remote/git_metadata.rs:176, :231-232

### GIT-025 — `ls-files` lists files through a junction, and a link by its own name
- Status: active (verified on Windows 11, 2026-12-20)
- Seen in: building @ file mentions (M3.29), Git 2.53.0.windows.1
- Symptom: In a work tree with a junction `jn` to a folder outside it,
  `git ls-files --cached --others --exclude-standard` lists `jn/secret.txt`: Git for Windows walks
  into the junction as if it were a folder. A file symlink to a file outside is listed by its own
  name, and `--cached` also lists tracked files deleted from the work tree. Ignored files (`dist/`,
  `.env`) are correctly left out.
- Handling: Git's list is a list of candidates, never proof that a path is safe to hand on.
  `files.search` resolves the real path of each path it returns, every link and junction included,
  and returns it only if it's a file inside the folder's own real path. The walk of a folder that
  isn't Git never follows or lists a link or junction.
- Proof: "lists what Git's ignore rules allow, and nothing a link leads to outside the checkout" and
  "walks a folder that isn't Git without following links or entering dependency folders" in
  `packages/core/src/files/files.test.ts`. A junction and a file link to a folder outside the
  project never come back, and an ignored or deleted file isn't listed.
- Last known versions: Git 2.53.0.windows.1
- Removal condition: none. A list from Git is never a security boundary.
- Source: `packages/git/src/files.ts`, `packages/core/src/files/search.ts`.

### GIT-026 — `gh pr create` isn't idempotent, and asks questions unless told not to
- Status: active. gh is only the fallback: with Mythra's sign-in, pull requests go through GitHub's REST API, whose
  `POST /pulls` answers 422 "already exists" and is handled the same way
- Seen in: 2.0 (M4.8 Land), gh 2.97
- Symptom: A second `gh pr create` for a branch that already has an open pull request exits 1 with
  `a pull request for branch "<head>" into branch "<base>" already exists:` and the URL on stderr. A
  create that timed out may still have opened the pull request. Without `--title`, `--body` and
  `GH_PROMPT_DISABLED`, gh prompts on a terminal nobody sees; without `--head` it offers to push.
- Handling: Always pass `--repo`, `--head`, `--base`, `--title` and `--body-file -` (the body on stdin, so
  a long one fits: PLATFORM-006) with `GH_PROMPT_DISABLED=1`. Record the intent before the call and never call it again for the same
  click. "Already exists" returns the named pull request instead of failing. After a timeout, look it
  up (`gh pr list --head --base`) when the user asks; never create again blindly.
- Proof: `packages/git/src/land.test.ts` ("reuses a pull request gh says already exists", against a
  fake `gh`); `apps/engine/src/features/land-pr.test.ts` (a double click opens one pull request).
- Last known versions: gh 2.97.0
- Removal condition: gh makes `pr create` idempotent for an existing head and base.

### GIT-027 — On Windows the `git` on the PATH can be a launcher that starts Git a second time
- Status: active
- Seen in: 2.0 (M7.6), Git for Windows 2.53.0
- Symptom: Git for Windows puts `Git\cmd` on the PATH. Its `git.exe` (46 KB) only sets up a few
  variables and starts `Git\mingw64\bin\git.exe`, so every command is two processes, and starting a
  process is most of what a short Git command costs on Windows: 64 to 71 ms a command through the
  launcher against 45 to 51 ms without it, on a busy PC. A snapshot is seven commands in a row.
- Handling: `gitProgram` looks where the PATH's first `git.exe` is and, if that Git installation has
  the real program next to it (`mingw64`, `clangarm64` or `mingw32`), runs that one. Hooks, SSH, the
  credential helper and LFS see the same setup either way. Anything else on the PATH runs as it is.
- Proof: "starts Git itself, not the launcher that Git for Windows puts on the PATH" in
  `packages/git/src/run.test.ts`.
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Git for Windows puts the real program on the PATH.
- Source: `packages/git/src/run.ts`.

### GIT-028 — A worktree whose making was cut short blocks making it again
- Status: active
- Seen in: 2.0 (M1.9's kill tests, 2026-12-21), Git 2.53.0.windows.1
- Symptom: `git worktree add -b mythra/<slug>` makes the branch first, then the folder. When the engine
  died after that and before it had recorded the worktree, the next start tried again and Git refused
  (`a branch named 'mythra/<slug>' already exists`): the new thread's first message couldn't run, and a
  worktree without Mythra's marker stayed on disk, which cleanup never removes.
- Handling: Recovery first removes what is left on that thread's own branch (`clearCutWorktree`): the
  folder (GIT-031), its registration with `--force --force`, since a Git that was killed leaves it
  locked, then the branch, bound to the tip it saw (GIT-021). It does so only for a checkout that is
  still `pending`, where nothing has run yet, and only for a folder right under the worktree root: a
  half-made one has no marker to say it's Mythra's, and the user may have switched another folder to
  that branch. It never does when the branch holds commits no other branch has. The same clears up after a
  worktree that couldn't be made, as when a `post-checkout` hook fails: its row names no folder, so nothing else would.
- Proof: `packages/git/src/worktrees.test.ts`, "clears a worktree whose making was cut short, so it can be
  made again, but never commits" and "never clears a folder that isn't Mythra's, the project's own
  included, for having the branch"; `apps/engine/src/kill-reopen-land.test.ts`, "a plan's item, with its
  worktree half made", made again from the commit it was sent from; `apps/engine/src/kill-reopen.test.ts`,
  the same for a sub-agent and for a thread an agent launched, made again from the parent's files;
  `packages/core/src/engine/engine.test.ts`, "leaves nothing of a worktree it couldn't make".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Never.
- Source: `packages/git/src/cut-worktree.ts`, `packages/core/src/engine/worktree.ts`

### GIT-029 — `check-ignore` refuses the literal pathspecs every other command runs with
- Status: active (verified on Windows 11, 2026-12-21)
- Seen in: building staleness (M4.2), Git 2.53.0.windows.1
- Symptom: `git --literal-pathspecs check-ignore -z --stdin` exits 128 with
  `fatal: … pathspec magic not supported by this command: 'literal'`, so nothing ever counts as
  ignored: every file a build or a dev server writes looks like an edit.
- Handling: `ignoredPaths` turns the option off for this one command. It takes paths, not patterns, so a
  name like `out [1].bin` is still matched as it stands. If the command fails anyway, every path counts.
- Proof: "tells an ignored path from one that counts, tracked files included" in
  `packages/git/src/snapshots.test.ts`.
- Last known versions: Git 2.53.0.windows.1
- Removal condition: `check-ignore` accepts literal pathspecs.
- Source: `packages/git/src/files.ts`.

### GIT-030 — Hashing the work tree writes objects into the repository
- Status: active (verified on Windows 11, 2026-12-21)
- Seen in: building staleness (M4.2), Git 2.53.0.windows.1
- Symptom: `add -A` and `write-tree` into a temporary index still write every changed file and every new
  tree as a loose object in `.git/objects`. Nothing refers to them, so a checkout whose tree is read
  after every edit grows until the user's own `git gc` runs.
- Handling: When only the tree's id is wanted (`hashTree`), Git writes to a
  temporary folder (`GIT_OBJECT_DIRECTORY`) and reads the repository's objects through
  `GIT_ALTERNATE_OBJECT_DIRECTORIES`. The folder goes away with the temporary index. A snapshot still
  writes to the repository, because its ref needs the objects.
- Proof: "hashes the files again and again without growing the repository" in
  `packages/git/src/snapshots.test.ts`: the same id a snapshot gives, and no new object.
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Git can hash a work tree without writing objects.
- Source: `packages/git/src/snapshots.ts`.

### GIT-031 — `git worktree remove` deletes the files a junction leads to
- Status: active (verified on Windows 11, 2026-12-21)
- Seen in: building the disposable trees (M4.4), Git 2.53.0.windows.1
- Symptom: Git for Windows walks into a junction as if it were a folder, also when it deletes. With an
  ignored `node_modules` in a worktree that is a junction to the project's own (a common way to share
  one install), `git worktree remove` empties the project's real `node_modules` and exits 0. It needs
  no `--force`: the junction is ignored, so the worktree counts as clean.
- Handling: Git never deletes a folder for Mythra. `deleteFolder` removes it with Node's `rm`, which
  takes a junction or link away as a link and leaves what it leads to, and only then does
  `git worktree remove --force` drop the registration of the folder that's gone. What Git's unforced
  command refuses is checked first: changes, a locked worktree, and submodules checked out in it.
  When a file can't be deleted, the registration stays, so Git never gets to walk what's left.
- Proof: "removes a junction in a worktree as a link, never the files it leads to" in
  `packages/git/src/worktrees.test.ts`.
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Git for Windows removes a junction without entering it, checked by that test
  with `git worktree remove` doing the deleting.
- Source: `packages/git/src/disk.ts`, `packages/git/src/worktrees.ts`.

### GIT-032 — A folder's files move before its branch, so a crash in between leaves them apart
- Status: active
- Seen in: 2.0 (M1.9's kill tests, 2026-12-21), Git 2.53.0.windows.1
- Symptom: Land, and a plan item's tick, move a checked-out branch with two Git commands: the files and
  the index (`read-tree -m -u`), then the branch (`update-ref`). With the engine killed between them, all
  that was coming in shows as staged changes. In the project folder those are changes the user never
  made, and the item couldn't be ticked any more. In the attempt's own folder Land then refused
  ("uncommitted changes") and so did Keep ("already kept"), so the attempt was stuck.
- Handling: Before the files move, `refs/worktree/mythra/move` (private to that worktree) is set to the
  commit they move to; one `update-ref --stdin` transaction then moves the branch and deletes that ref.
  At the next start recovery looks in the attempt's folder and in the one that has the target, for a Land
  that was cut short, and in the one an item landed in that isn't ticked yet (`recoverTicks`): where the
  ref is still there, `read-tree -m -u <that commit> HEAD` takes the files to what HEAD has
  (`undoCutMove`). That changes only paths still as the move left them, refuses as a whole when one was
  edited since (Land's notice then says so), and is tried once. Not covered: Git itself ended while it
  writes files (the PC loses power), which leaves what a killed `git merge` leaves.
- Proof: `packages/git/src/land.test.ts`, "a move cut short is undone once, after the Git still at it, and
  never over later edits"; `apps/engine/src/kill-reopen-land.test.ts`, the attempt's folder, the project
  folder and a plan's tick.
- Last known versions: Git 2.53.0.windows.1
- Removal condition: none; no Git command moves both at once.
- Source: `packages/git/src/land.ts`, `packages/core/src/land/recover.ts`,
  `packages/core/src/plans/tick.ts`

### GIT-033 — On Windows, two Git processes storing the same new file at once: one fails
- Status: active
- Seen in: 2.0 (M1.9, 2026-12-21), Git 2.53.0.windows.1
- Symptom: `git add` or `write-tree` stops with `unable to write file .git/objects/…: Permission denied`.
  Git for Windows puts a new object in place by renaming a temporary file, and that fails while another
  process is putting the same object there. It takes several snapshots of one folder at the same moment,
  as when an agent that has new files starts sub-agents in worktrees of their own: with 60 new files, 18
  of 90 snapshots taken three at a time failed. Each of those sub-agents had no worktree and didn't start.
- Handling: A snapshot runs `add` and `write-tree` again, up to five times with a short pause (`storing`).
  They only add objects, to an index of the snapshot's own, and what the other process stored is skipped
  the next time. A file another program has open for itself (`open("…"): Permission denied`) gets two more tries.
  Any other failure is reported at once.
- Proof: `packages/git/src/snapshots.test.ts`, "goes on when another Git was storing the same new file, and
  fails at once on anything else". With it, none of 250 snapshots taken three and eight at a time failed.
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Git for Windows takes an object that is already there for stored.
- Source: `packages/git/src/add-all.ts`

### GIT-034 — A clean `git status` hides work that goes with a worktree's folder
- Status: active
- Seen in: 2.0 (M4.6, 2026-12-21), Git 2.53.0.windows.1
- Symptom: Commits made on a detached HEAD (a rebase or a bisect leaves one) are on no branch, and a
  worktree somebody made in an ignored folder inside this one (Claude Code makes its own under
  `.claude/worktrees`) isn't listed as untracked. `git status` is empty for both, `git worktree remove`
  asks nothing, and the commits, or the other worktree with its changes, are gone. Mythra kept the
  worktree's own branch and said its commits were safe there, which they weren't.
- Handling: `hiddenWork` looks for both, and for submodules, before a worktree is removed: commits HEAD has
  that no branch, tag or remote branch has, and registered worktrees with a path inside this one. Such a
  worktree stays, and Land's cleanup and Disk space say why. When a detached HEAD's work is on the branch it
  landed in, it can go. Not covered: a removal the user agreed to lose changes for.
- Proof: "keeps a worktree with work a clean status hides, which its branch wouldn't save" in
  `packages/git/src/worktrees.test.ts`; `packages/core/src/disk/disk.test.ts` for the reason shown.
- Last known versions: Git 2.53.0.windows.1
- Removal condition: none; Git treats both as nothing to lose.
- Source: `packages/git/src/hidden-work.ts`, `packages/core/src/land/cleanup.ts`.

### GIT-035 — Making a GitHub repository isn't idempotent, and can fail after it was made
- Status: active
- Seen in: 2.0 (M7.8 F1 and F7, 2026-12-22), from GitHub's documented behaviour; not run for real
- Symptom: `POST /user/repos` makes the repository and then answers. A call that timed out, lost its connection
  or met a gateway error may have made one, and asking again then says the name is taken. Adding the remote and
  the first push come after it, and can each fail while the repository exists.
- Handling: Asked once, with a 60 s limit. No answer or a 5xx is `unsure`, and the UI says to look on GitHub first.
  Only a 401, where nothing was made, is asked once more, with a renewed token (GIT-038). A connection that was
  never made is `notCreated`. The remote is added and the branch pushed by a `git push -u` of its own,
  once, with a 10-minute limit (GIT-036), its Git LFS files first (GIT-041). When that fails the repository is still
  `created`, with a problem that says nothing was pushed. Names are checked first (`repoNameProblem`).
- Proof: `apps/engine/src/features/github.test.ts`, "says what became of the repository, and asks GitHub only
  once"; `packages/protocol/src/github-name.test.ts`.
- Last known versions: GitHub REST API, 2026-12
- Removal condition: GitHub makes creating a repository idempotent.
- Source: `apps/engine/src/github/repository.ts`

### GIT-036 — Git has no sign-in for GitHub, or another account's
- Status: active
- Seen in: 2.0 (M7.8 F7, 2026-12-22)
- Symptom: Git may have no sign-in for github.com, or another account's, and then an HTTPS push asks or fails. A
  token in the URL ends up in `.git/config`, one in `-c http.extraHeader` on a command line. The user's own helpers
  store what worked.
- Handling: For each network command to GitHub, `credential.<site>.helper` is set through `GIT_CONFIG_COUNT` in the command's
  environment (the same as `git -c`): an empty value first, which drops the user's own helpers, so none of them
  keeps the token, then a shell function that answers `get` with the variable the token is in. The helper's text
  has only the variable's name. The token is never on a command line, in a file or in config, and only that
  command's own processes have it in their environment; the project's hooks don't run (GIT-039). A remote with an SSH
  address is reached over https for that command, by an `insteadOf` for exactly its URL. A user's own `insteadOf`
  for exactly that URL wins, and then no token is offered. The token goes to `site` only.
- Proof: `apps/engine/src/features/github.test.ts`, "makes a private repository and pushes to it, with no secret
  anywhere else" (Git's real `http-backend` behind the token); `packages/git/src/network.test.ts`, "signs in to %s,
  over https, with the token only in the environment".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: none.
- Source: `packages/git/src/network.ts`

### GIT-037 — GitHub's browser sign-in comes back to a port of this computer
- Status: active
- Seen in: 2.0 (M7.8 F7, 2026-12-22), from GitHub's docs; a real sign-in wasn't run
- Symptom: A desktop app has no web address to be sent back to. GitHub allows a loopback `redirect_uri` with any
  port: "The `redirect_uri` does not need to match the port specified in the callback URL for the app." The path must
  match, and the docs advise `127.0.0.1` over `localhost`. Anything on the computer, web pages included, can call
  that port. A user who closes the tab never comes back, and GitHub's code can be used once, within 10 minutes.
- Handling: The app is registered with `http://127.0.0.1/callback`, no wildcard. Each sign-in listens on a port the
  system picks, on 127.0.0.1 only, and sends that port along, with a random `state` and a PKCE challenge
  (`S256`). Another path, `state` or `Host` gets a 400 and changes nothing. The first right callback closes the
  listener to everyone else, and the page it gets says how the sign-in really went. Cancel, and a limit of 5
  minutes, close it too. Pressing Sign in again meanwhile opens the same page again. Nothing is retried.
- Proof: `apps/engine/src/features/github.test.ts`, "signs in through the browser, takes one callback, and signs
  out" and "ends a sign-in that was refused, cancelled or left, …", against `apps/engine/src/dev/fake-github.ts`.
- Last known versions: GitHub, 2026-12
- Removal condition: none.
- Source: `apps/engine/src/github/browser-flow.ts`;
  https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#loopback-redirect-urls

### GIT-038 — GitHub's tokens end after 8 hours, and a refresh token works once
- Status: active
- Seen in: 2.0 (M7.8 F7, 2026-12-22), from GitHub's docs
- Symptom: With "Expire user access tokens" on (the only choice for apps registered from 2027-01-05), the access token
  ends after 8 hours. Its refresh token ends after 6 months without use, and using it ends both old tokens. An answer
  that gets lost loses the sign-in, and two renewals at once make one of them fail.
- Handling: Both tokens and their ends are in one keychain entry (`github-token`), written in one go. The pair is
  renewed when a request comes within 10 minutes of the end, or after a 401, at most once per request and one
  at a time. A 401 after that, `bad_refresh_token`, or a refresh token past its end signs Mythra out with the reason.
  No connection, or an error about the app itself, leaves the sign-in as it was. Works without expiry too.
- Proof: `apps/engine/src/features/github.test.ts`, "renews a token that's about to end or was refused, once, and
  keeps the new pair" and "signs out, with the reason, when the sign-in can't be renewed".
- Last known versions: GitHub, 2026-12
- Removal condition: none.
- Source: `apps/engine/src/github/tokens.ts`, `apps/engine/src/features/github.ts`

### GIT-039 — A hook, or maintenance Git leaves running, would have the sign-in
- Status: active
- Seen in: 2.0 (2026-12-23), from Git's documented behaviour, and in the test
- Symptom: Git runs a repository's hooks (`pre-push`, `reference-transaction`, `post-checkout`) and `git maintenance`
  with the command's own environment, which has the token (GIT-036). A hook is the project's code. A network command
  that GitHub refuses says so in many ways, and one that failed for another reason may have worked.
- Handling: `runNetwork` is the one place fetch, push, clone, `ls-remote` and Git LFS run. Signed in, a command has
  `core.hooksPath=/dev/null`, `maintenance.auto=false`, `gc.auto=0` and `GIT_TRACE_REDACT=1`. Only a command GitHub
  turned away over who's asking runs again: with a renewed token, then with Git's own credentials, each once, all
  within one limit. Then it's `github-sign-in` ("Sign in to GitHub in Mythra to use acme/web.") or `github-denied`,
  with GitHub's words. A push that failed over anything else is never repeated.
- Proof: `packages/git/src/network.test.ts`; `apps/engine/src/github/network.test.ts`, "pushes with the token, runs no
  hook with it, and says so when it can't".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Never.
- Source: `packages/git/src/network.ts`

### GIT-040 — GitHub refuses a push that changes workflow files without the `workflow` scope
- Status: active
- Seen in: 2.0 (2026-12-23), from GitHub's docs; a real push wasn't run
- Symptom: An OAuth App's token with `repo` alone can't push a commit that changes a file in `.github/workflows`:
  "refusing to allow an OAuth App to create or update workflow `…` without `workflow` scope". The rest of the push
  is refused with it. A sign-in made before Mythra asked for the scope still lacks it.
- Handling: Mythra asks for `repo workflow`. When GitHub refuses over it, and Git's own credentials don't get in
  either, the message says to sign out and in again.
- Proof: `packages/git/src/network.test.ts`, "says how to get past a sign-in that doesn't cover workflows".
- Last known versions: GitHub, 2026-12
- Removal condition: GitHub drops the scope.
- Source: `packages/git/src/network.ts`, `apps/engine/src/github/browser-flow.ts`

### GIT-041 — A push without hooks leaves the Git LFS files behind
- Status: active
- Seen in: 2.0 (2026-12-23)
- Symptom: Commits hold only pointers to Git LFS files. The `pre-push` hook that Git LFS installs uploads the files,
  and Mythra pushes with `--no-verify`. GitHub then refuses the push (GH008), and other servers take commits whose
  files nobody else can get.
- Handling: Hooks stay off, since they're the project's code and would have the token (GIT-039). Before each push
  Mythra runs what that hook runs, `git lfs pre-push <remote>` with the hook's input, signed in the same way, for up to
  30 minutes. When a file is missing or doesn't go up, or Git LFS isn't installed and the commit's `.gitattributes`
  needs it, nothing is pushed and the message says why. Only the top `.gitattributes`, or files stored for Git LFS
  in the repository, make it run.
- Proof: `packages/git/src/lfs.test.ts` and `apps/engine/src/github/network.test.ts`, both with the real Git LFS,
  skipped where it isn't installed.
- Last known versions: git-lfs 3.7.1, Git 2.53.0.windows.1
- Removal condition: Never.
- Source: `packages/git/src/lfs.ts`

### GIT-042 — A clone fails over one large file, and `git lfs pull` can do nothing and say it worked
- Status: active
- Seen in: 2.0 (2026-12-23)
- Symptom: Git LFS downloads during the checkout, so one file that can't be had fails the whole clone after all the
  rest arrived. And Mythra runs Git with `--literal-pathspecs`, which `git lfs pull` inherits: its own patterns
  then match nothing, every file stays a pointer and it exits 0.
- Handling: The clone runs with `GIT_LFS_SKIP_SMUDGE=1`. Then, when any `.gitattributes` asks for Git LFS,
  `git lfs install --local` and `git lfs pull`; if those fail the project is still made and says what's missing. Every
  `git lfs` command runs with `--no-literal-pathspecs`. A clone that stands still for 2 minutes ends, and the folder of
  one that fails or is stopped goes (PLATFORM-096).
- Proof: `apps/engine/src/github/network.test.ts` (the cloned file's content); `apps/engine/src/features/remotes.test.ts`,
  "clones a repository of the account's as a new project, and leaves nothing when it can't".
- Last known versions: git-lfs 3.7.1, Git 2.53.0.windows.1
- Removal condition: Git LFS ignores `GIT_LITERAL_PATHSPECS`.
- Source: `packages/git/src/clone.ts`, `packages/git/src/run.ts`

### GIT-043 — Merging a pull request can't be taken back, and its answer can get lost
- Status: active
- Seen in: 2.0 (2026-12-23), from GitHub's docs
- Symptom: `PUT /repos/{owner}/{repo}/pulls/{n}/merge` merges whatever the head is by then, unless `sha` names it.
  A request that timed out may have merged it, and a second one is refused with 405. Only GraphQL
  (`viewerDefaultMergeMethod`) has the way GitHub's own button starts on.
- Handling: The user confirms one method and one head, which goes along as `sha`; a 409 means new commits came and
  nothing was merged. The intent is recorded first and GitHub is asked once. No answer is `unknown`, and
  `land.refresh` finds out. When GitHub refuses, Mythra looks whether it's merged already before it says so.
- Proof: `apps/engine/src/features/remotes.test.ts`, "opens a pull request and merges it once confirmed, all with the
  sign-in; then main follows".
- Last known versions: GitHub REST API, 2026-12
- Removal condition: Never.
- Source: `apps/engine/src/github/pulls.ts`, `packages/core/src/land/merge-pr.ts`

### GIT-044 — A first commit of a folder nobody reviewed can take secrets and huge files
- Status: active
- Seen in: 2.0 (H3, 2026-12-23)
- Symptom: Mythra makes a repository of a plain folder and commits what's there. `git add -A` would take `.env`
  files, private keys, videos and `node_modules`, and take a repository inside as a link that no clone can follow.
  Once pushed, a secret is out, and GitHub refuses a push with a file over 100 MB.
- Handling: A `.gitignore` is written only when there's none. Left out: names that hold secrets (`.env*`, keys,
  credentials, `.ssh/` and the like; example files are fine), files whose text has a private key or a token in a
  form its issuer documents, files over 50 MB, and repositories inside. Each is reported, and goes into the
  repository's own `info/exclude`, which is never shared, so no later commit takes it by accident. The index
  is filled from nothing, so something staged earlier can't bring one back. Over 50,000 files or 1 GiB nothing
  is committed at all. No file of the user's is moved, changed or deleted.
- Proof: `packages/git/src/start.test.ts`, "keeps secrets, large files and repositories out of the first commit, and
  says which" and "leaves the user's .gitignore as it is, and commits nothing when there's far too much".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: none.
- Source: `packages/git/src/first-files.ts`, `packages/git/src/left-out.ts`

### GIT-045 — A local branch can be behind its remote, and asking the remote can hang
- Status: active
- Seen in: 2.0 (H3, 2026-12-23)
- Symptom: A thread that starts from the local branch works on old code when somebody pushed since. `git pull` would
  move the user's branch and files. A fetch can wait for a sign-in nobody sees, or for a network that isn't there.
- Handling: One `fetchBranch` (a private ref, no prompt) with a deadline of a few seconds, before the worktree is
  made. When the remote's branch only has more commits, the worktree starts from its commit. When both have commits
  of their own, or the remote can't be asked, it starts from the local branch and the thread says so in one line.
  The user's branch, index and files never move. Never retried.
- Proof: `packages/git/src/start.test.ts`, "is the remote's when that's ahead, and the local one when they diverged or
  it can't be asked"; `packages/core/src/engine/project-git.test.ts`.
- Last known versions: Git 2.53.0.windows.1
- Removal condition: none.
- Source: `packages/git/src/latest.ts`

### GIT-046 — Committing for the user in their own folder
- Status: active
- Seen in: 2.0 (H3, 2026-12-23)
- Symptom: "Commit them first" commits in the folder the user works in. Another branch may be checked out since they
  looked, a merge or rebase may be half done (a commit would end it wrongly), and an untracked file may be a
  secret.
- Handling: The branch the user saw is sent along and has to be the one checked out. Refused in the middle of a
  merge, rebase, cherry-pick or revert. Everything uncommitted goes into one commit, built like a Keep, except new
  files that GIT-044 would leave out: they stay where they are and are reported. No hook runs and nothing is
  pushed. It holds the folder's Git lease, so nothing works there meanwhile.
- Proof: `packages/git/src/start.test.ts`, "'Commit them first' takes every change but a new secret, on the branch the
  user saw".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: none.
- Source: `packages/git/src/commit-changes.ts`

### GIT-048 — Git finds the user's changes in the way only when it moves the files, and names just the first
- Status: active
- Seen in: 2.0 (an audit, 2026-12-23), Git 2.53.0.windows.1
- Symptom: `read-tree -m -u` refuses over uncommitted changes in files it would write, but only when it gets there,
  which in Land is after the checks, and it names one file. `git status` doesn't show ignored files, and those are
  refused over too. A file the user deleted isn't refused: it just comes back.
- Handling: Land's preview compares the paths the merge changes (`diff-tree`) with `git status`, and looks on disk
  for ignored files where it adds one. A file where a folder goes, and the other way round, counts. Names that differ
  only in case are one file on Windows and macOS. `read-tree` stays the last guard.
- Proof: `packages/git/src/own-changes.test.ts`, "finds what the move would touch, …"; `apps/engine/src/features/land-mine.test.ts`,
  "asks before any check runs what to do with your changes in the way, …".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Git can list every path a move would refuse over without moving anything.
- Source: `packages/git/src/own-changes.ts`

### GIT-049 — `git stash` works by place in the list, and the list moves
- Status: active
- Seen in: 2.0 (2026-12-23), Git 2.53.0.windows.1
- Symptom: `git stash drop` and `pop` take `stash@{n}`. All worktrees share the list, and the user or an editor can add
  or take one at any moment, so `n` may name somebody else's stash by then. `git stash push -- <paths>` also puts
  everything that was staged in the stash.
- Handling: Mythra makes the stash itself, in Git's own format, with only the files in the way, and puts it on the
  list with `git stash store` before any file changes. It's always looked up by its commit. After a drop, Git's answer
  says which commit it dropped; when that's another one, it goes back on the list under its own message.
- Proof: `packages/git/src/own-changes.test.ts`, "never takes another stash off the list, …" and "goes on Git's own list, …".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: `git stash drop` takes a commit.
- Source: `packages/git/src/stash-list.ts`, `packages/git/src/set-aside.ts`

### GIT-050 — `git stash pop` writes conflict marks into files, and a crash halfway leaves no way to tell
- Status: active
- Seen in: 2.0 (2026-12-23), Git 2.53.0.windows.1
- Symptom: When the changes no longer fit, `git stash pop` leaves conflict marks in the files and unmerged entries in the
  index, unasked. It refuses when an untracked file of the stash is there already, even with the same content. Cut
  short, it leaves some files back and the stash on the list, and a second `pop` then refuses.
- Handling: `putBack` works the merge out in memory (`merge-tree`, GIT-017) and writes nothing when it conflicts, unless
  the user asked for the marks. Each file must be as HEAD has it or back already; anything else is a newer edit, and
  then nothing is written. So it can be done again after a crash at any step. What was staged is staged again. The
  files are looked at once more before the stash is dropped.
- Proof: `packages/git/src/own-changes.test.ts`, "stays on the list when it no longer fits; …" and "comes back whole after
  a crash …"; `apps/engine/src/kill-reopen-land.test.ts`, "Land, with the user's changes set aside: …".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: none.
- Source: `packages/git/src/set-aside.ts`, `packages/core/src/land/mine.ts`

### GIT-051 — A repository's own config names programs that would get the sign-in, and can switch TLS checks off
- Status: active
- Seen in: 2.0 (a security review, 2026-12-23), Git 2.53.0.windows.1, git-lfs 3.7.1
- Symptom: Without a hook, `.git/config` still makes a network command start programs, and they'd have the token
  in their environment (GIT-036): `remote.<name>.vcs` with an alias, `core.sshCommand` (for a submodule, a promisor
  remote or a Git LFS address), `core.alternateRefsCommand`, `gpg.program` on a signed push, another host's
  credential helper (`fetch.bundleURI`, `lfs.url`), and Git LFS transfer agents. And `http.proxy` with
  `http.sslVerify=false` or an `http.sslCAInfo` of its own lets a proxy pass for GitHub and read the token.
- Handling: Signed in, a command runs in a private repository with the config that was looked at (GIT-053), so none
  of the repository's own programs, hooks or TLS settings reach it, and none written meanwhile does. On top of
  that only the site's protocol is allowed (`GIT_ALLOW_PROTOCOL`), `GIT_SSH_COMMAND` refuses, all other credential
  helpers are dropped, pushes aren't signed, the alternates' command is `:`, and submodules are never fetched or
  pushed; where the user has pushes recurse, the push only checks them. A trusted project whose own config sets
  `http.*.ssl*` checks, `hook.*.command` (Git 2.54) or, for `git lfs`, agents and extensions needs them, so there the
  token isn't used at all: Git's own credentials are, and if those don't get in the message names the setting.
  In the user's own config these are the user's wish and stay, but for hooks. What's left: `git clone` and the
  `git lfs pull` after it run in place, in a folder Git has just made, where a program would have to write to the
  clone's `.git/config` in that moment; and whoever can write to the user's own Git config or Mythra's data folder.
- Proof: `apps/engine/src/github/network.test.ts`, "gives the token to no program that the project's Git config
  names"; `packages/git/src/network.test.ts`, "keeps the token back when the repository's own config could give it
  away".
- Last known versions: Git 2.53.0.windows.1, git-lfs 3.7.1
- Removal condition: Never.
- Source: `packages/git/src/network.ts`, `packages/git/src/network-config.ts`

### GIT-052 — A remote's URL can hold `..`, and an API path made of it goes somewhere else
- Status: active
- Seen in: 2.0 (a security review, 2026-12-23)
- Symptom: `https://github.com/../user` as a remote made the path `/repos/../user`, which `fetch` turns into `/user`: another
  call of GitHub's API, with the token. Escaping doesn't help, as `..` has nothing to escape.
- Handling: Only names GitHub has are a repository (`gitHubRepo`): letters, digits and `-` for an owner, and `_` for a
  company's managed accounts; also `.` in a repository's name, but not `.` or `..`. Any other URL isn't on GitHub, so it gets
  no token either. `repoPath` checks again and escapes each part.
- Proof: `packages/git/src/network.test.ts`, "takes %s for no repository of GitHub's".
- Last known versions: GitHub REST API, 2026-12
- Removal condition: Never.
- Source: `packages/git/src/github-url.ts`, `apps/engine/src/github/pulls.ts`

### GIT-053 — Git reads `.git/config` anew in each process, so a check before the command proves nothing
- Status: active
- Seen in: 2.0 (a security review, 2026-12-23), Git 2.53.0.windows.1, git-lfs 3.7.1
- Symptom: A program can write to `.git/config` between Mythra's look and the command, or while it runs, and Git has no
  switch to ignore that file. Without the token too, a fetch or push in a project nobody vouched for ran its hooks,
  `core.sshCommand`, credential helpers and the like. A push to a remote that's a folder runs that folder's hooks.
- Handling: Signed in, and always in a project that isn't trusted, the command runs in a bare repository of Mythra's own
  (`inPrivateRepo`), made for it in Mythra's data folder. It has the user's objects (`GIT_OBJECT_DIRECTORY`) and a copy of
  their refs. The config was read once, before; the user's part and a short list of the repository's harmless
  settings (`CARRIED`) go on the command itself, and no other config file is read. Refs it wrote for the remote's
  branches come back afterwards. It never collects garbage, as it knows few of the user's refs. In an untrusted project
  `ext::` remotes and pushes to a folder are refused, and when a command fails without a setting that was left
  out, the error is `untrusted` and names it. A trusted project without the token runs in place, as Git would.
  Git's other commands (status, snapshots, moving a branch) aren't covered: they have no token.
- Proof: `packages/git/src/network.test.ts`, "runs with the config it looked at, whatever is written to the repository's
  meanwhile"; `apps/engine/src/github/network.test.ts`, "runs nothing an untrusted project brings along, …" and
  "uploads Git LFS files with a push, …" (with an agent set just before the upload); `apps/engine/src/features/remotes.test.ts`, "says when a
  push needs the project trusted, …".
- Last known versions: Git 2.53.0.windows.1, git-lfs 3.7.1
- Removal condition: Git can run a command without a repository's own config.
- Source: `packages/git/src/private-repo.ts`, `packages/git/src/network-config.ts`, `packages/git/src/network.ts`

### GIT-054 — A merge begun and not finished leaves a tree that looks like work to commit
- Status: active
- Seen in: 2.0 (a live test against GitHub, 2026-12-23), Git 2.53.0.windows.1
- Symptom: An agent ran `git merge main`, met a conflict and stopped there. The files then hold `<<<<<<<` marks and the
  checkout has `MERGE_HEAD` and unmerged index entries, but a commit made from a tree (`commit-tree`) knows of none of it:
  Keep committed the marks as if they were the work, with one parent, so the merge was lost as well. Setting the index to
  that commit cleared the conflicts, and Git said "All conflicts fixed but you are still merging".
- Handling: Keep first looks for what Git leaves while something is under way (`MERGE_HEAD`, `rebase-merge`, `rebase-apply`,
  `CHERRY_PICK_HEAD`, `REVERT_HEAD` in the checkout's own Git folder) and for unmerged paths, and refuses (`unfinished`),
  naming the files. A merge that's resolved but not committed is refused too: its commit needs both parents.
- Proof: `apps/engine/src/features/undo.test.ts`, "Keep refuses while the agent's merge has conflicts, or is resolved and not
  committed".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Never.
- Source: `packages/git/src/under-way.ts`, `packages/core/src/engine/keep.ts`

### GIT-055 — A file written back with other line endings stays "modified", and `--refresh` doesn't help
- Status: active
- Seen in: 2.0 (a live test, 2026-12-23), Git 2.53.0.windows.1 with its default `core.autocrlf=true`
- Symptom: The agent writes `\n`, and Keep records that size in the index. Undo has Git write the file (GIT-013), which gives
  it `\r\n`. The size in the index is now another one, and Git takes that alone for a change: `git status` lists the file as
  modified with an empty diff, also after `update-index --refresh`. Land then said the attempt has uncommitted changes.
- Handling: After a restore, the restored files that Git lists as changed and whose index entry is exactly what was restored
  get that same entry again. That drops the recorded size, so Git reads the file. Entries that differ (what's staged) aren't
  touched, and a failure is ignored: the files are right either way.
- Proof: `packages/git/src/restore-paths.test.ts`, "leaves no file listed as modified because its line endings came back as Git
  writes them".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: `git update-index --refresh` compares the content when the size differs.
- Source: `packages/git/src/restore-paths.ts`

### GIT-056 — Putting back the files of a merge, rebase, cherry-pick or revert doesn't end it, and `--abort` touches more than those
- Status: active
- Seen in: 2.0 (a live test, 2026-12-23), Git 2.53.0.windows.1
- Symptom: Undoing a turn that ran `git merge` put its files back, but `MERGE_HEAD` and the unmerged index entries stayed.
  Git went on merging into files that had none of it, and Keep refused from then on (GIT-054). The same goes for a rebase, a
  cherry-pick and a revert. `--abort` isn't the way: it resets the files itself, so edits that undo leaves alone could go with it.
- Handling: Each turn's snapshots note what's under way (`snapshots.merging`), as text that stays the same until it ends: the
  commits merged in; for a rebase, the branch, where it was and what it goes onto; for several picks, where they began and the last one.
  Undo calls it off only when one of the turns it undoes began it. The user's own stays: one from before the turn, one begun
  outside the turns, and any that nobody noted (snapshots from before schema 20, which could miss a rebase, cherry-pick or revert).
  - Calling off is `git reset --mixed` after the files are back: it forgets a merge or a single pick, sets the index to HEAD and touches
    no file. The picks still to come go with `git cherry-pick --quit`; those already committed stay, as every commit does.
  - A rebase works on a detached HEAD and moves its branch only at the end. So the index goes to where the branch is, HEAD to the
    branch, and `git rebase --quit` ends it. The copies it made are left behind, as with `--abort`. If the branch moved, undo refuses.
  - Git starts these only when nothing is staged, so nothing of the user's is unstaged. `git revert -n` is the exception: what was
    staged before it is unstaged too, and Redo stages it again. If Git refuses (a lock), the files go back as they were. Edits that
    `autoStash` set aside end up in the stash list.
  - Before that, Git's notes (`MERGE_HEAD`, `sequencer`, `rebase-merge` and so on, and `refs/rewritten/`) and the index entries that
    differ from where HEAD goes are saved as a Git object named in the undo's record, and Redo puts them back with the files. It
    refuses, with nothing changed, when HEAD moved, something else is under way, or Git no longer has the object or the commits.
  - `git am` isn't called off: Git keeps nothing that tells one from the next.
- Proof: `apps/engine/src/features/undo.test.ts`, "calls off the merge an undone turn began, so what's left can be kept, and Redo
  brings it back" and "calls off the rebase an undone turn began, back on its branch, and after Redo it can be finished";
  `packages/core/src/undo/plan.test.ts`. Tried by hand (2026-12-23): one pick and several, reverts, `--apply`, `--rebase-merges`,
  `--autostash`, a linked worktree, a detached HEAD, and a calling off that was cut short.
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Never.
- Source: `packages/git/src/call-off.ts`, `packages/core/src/undo/plan.ts`

### GIT-057 — A merge can conflict without any file having a conflict
- Status: active
- Seen in: 2.0 (a review, 2026-12-24), Git 2.53.0.windows.1
- Symptom: One branch splits a folder in two, the other adds a file to it. `git merge` stops ("directory rename split"), and
  `merge-tree` exits 1, but its list of files with conflicts is empty. Land read the empty list as a clean merge and
  landed what Git would have stopped at, with the new file in the old folder.
- Handling: The exit code says whether there's a conflict, as Git's manual asks. When no file is listed, the paths come from
  the conflict messages (the folder's); without those either, it's an error.
- Proof: `packages/git/src/land.test.ts`, "a conflict over where a folder went stops it too, though no file has one".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Never.
- Source: `packages/git/src/land.ts` (`mergeTrees`)

### GIT-058 — `read-tree -u` can stop halfway, with some files moved
- Status: active
- Seen in: 2.0 (a review, 2026-12-24), Git 2.53.0.windows.1
- Symptom: Git checks every file before it writes the first, so local changes stop a move with nothing changed. But a smudge
  filter that fails (Git LFS without the file) or a file it can't write stops it later: what was written stays, and the
  index still has the old commit. Land said that local changes were in the way, and left files changed that the user never
  touched, which then were in the way of every later Land.
- Handling: When Git's message isn't one of its refusals, the files that are as the move writes them (and were written since it
  began), or gone, go back with `restorePaths`, and the error is `git-failed`. It's `restore-partial` when that fails too.
  Not covered: a move ended at its time limit, or with the PC (GIT-032).
- Proof: `packages/git/src/land.test.ts`, "a move Git stops in the middle of leaves every file as it was, and isn't called the
  user's changes".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Never.
- Source: `packages/git/src/half-moved.ts`, `packages/git/src/land.ts` (`moveFiles`)

### GIT-059 — A worktree's paths can be relative
- Status: active
- Seen in: 2.0 (a review, 2026-12-24), Git 2.53.0.windows.1
- Symptom: With the user's `worktree.useRelativePaths` (Git 2.48), `.git/worktrees/<id>/gitdir` is relative to its own folder.
  Mythra read it from the engine's, so it didn't know its own worktree once the folder was gone: it couldn't be removed
  ("Mythra didn't create this worktree"), and its branch couldn't be used again.
- Handling: Both links, that one and the worktree's `.git` file, are resolved from the folder they're in.
- Proof: `packages/git/src/worktrees.test.ts`, "removes a worktree whose folder was deleted by hand, then re-creates its branch".
- Last known versions: Git 2.53.0.windows.1
- Removal condition: Never.
- Source: `packages/git/src/worktrees.ts`
