# Pull requests and merging

Automated tests and checks are disabled locally and on GitHub until Morgan
explicitly reintroduces them. There is no Verify gate, lint/type/unit/browser/
native/performance requirement, mandatory audit ceremony or CI waiting period.

1. Work on a topic branch with one coherent concern. Inspect the diff and Git
   state, preserve unrelated work, and describe the resulting behavior honestly.
2. The originating development chat commits and pushes the intended changes,
   creates or updates the PR, and attaches it to that chat. Inspect existing PRs
   before creating one. A PR request alone does not authorize merging.
3. When Morgan authorizes a merge, complete it in the originating development
   chat unless he requests a handoff. No separate thread or worktree is required.
4. Confirm the repository, PR, head and base commits. Resolve in-scope review
   findings. If the source changes, update the PR description and confirm the
   final head before merging. Merge only within Morgan's authorization.
   Do not run tests or wait for automated checks before or after merging.
5. Confirm the PR's merged state and merge commit through GitHub, including
   squash/rebase evidence. Delete the obsolete topic branch locally and remotely
   after switching off it and preserving additional unmerged commits, protected
   branches, open-PR branches and branches in active worktrees. Fetch/prune and
   synchronize local main only when this will not disturb another chat's work.
6. Report the PR URL, merge commit, known limitations and cleanup state.
   Keep the originating development chat available.

A merge does not authorize a release. A release needs Morgan's explicit request
and chosen version; follow [releasing.md](releasing.md). GitHub branch protection
must not require removed automated checks. Do not recreate legacy gates or
enable a different check to replace them.
