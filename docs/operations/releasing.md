# Releasing

How a version of Mythra Code goes out (PLAN.md section 4). Each machine builds and signs its own half;
one of them then publishes both. The scripts are in [`scripts/release/`](../../scripts/release/). They
build, sign, upload and publish, and run no tests: run `pnpm check` and the
[update drill](update-drill.md) before you start. Every step has a hard time limit, and one that hits
it stops and prints its name and its log.

**The Windows half works today. The Mac half (M7.4) doesn't exist yet**, so a release can't be
published yet, only dry-run.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm release:status` | Reads only. Says what is built, signed and published for this checkout's version, and which version installs are offered now. |
| `pnpm release:build` | Builds this machine's half from the current commit, signs it for the updater, and checks the signature against the public key in this repo. Refuses uncommitted changes. Publishes nothing. |
| `pnpm release:publish --dry-run` | Everything but the upload: checks both halves, asks GitHub what's there, writes `latest.json` and lists what is in the way. Exits with 1 if anything is. |
| `pnpm release:publish --confirm <version>` | Uploads both halves and `latest.json` as a draft, compares what GitHub received with what was built, then publishes a **prerelease**, which no install is offered. |
| `pnpm release:promote --dry-run` | Everything but the change: reads the published `latest.json` back and checks that both platforms' files are there and signed by the keys installs trust. |
| `pnpm release:promote --confirm <version>` | Makes that prerelease the latest release. **From then on every install, 1.x included, is offered it.** |

Publish and promote do nothing without `--dry-run` or `--confirm`, and `--confirm` must name the
version of this checkout.

## Step by step

1. **Version and notes.** Set `version` in `apps/desktop/src-tauri/tauri.conf.json` (the one that
   counts) and in `src-tauri/Cargo.toml` to match, and run any cargo command so `Cargo.lock` follows.
   Write the notes in `docs/releases/<version>.md`; they show on GitHub and in 1.x's update notice.
   A version with a suffix, such as `2.0.0-rc.1`, can be published but never promoted.
2. **Commit and push.** Both halves must come from the same commit, and it must be on GitHub for the
   tag to point at. Pushing stays disabled until Morgan says so (M7.9).
3. **Build** on each machine: `pnpm release:build`.
4. **Bring the halves together.** Copy the other machine's folder next to this one's (below).
5. **Publish:** `pnpm release:publish --dry-run`, then with `--confirm`.
6. **Drill the published files** ([update drill](update-drill.md#at-release-time)), and wait for
   Morgan's go.
7. **Promote:** `pnpm release:promote --dry-run`, then with `--confirm`.

## Where things are

`%LOCALAPPDATA%\mythra-dev\release\` (on a Mac, `~/Library/Caches/mythra-dev/release/`):

```
<version>/windows/   half.json, MythraCode_<version>_x64-setup.exe and its .sig
<version>/macos/     half.json, MythraCode_<version>_aarch64.app.tar.gz and its .sig, and the DMG
<version>/latest.json
logs/<command>/      one file per step
```

`half.json` records the commit, the time, and each file's size and SHA-256, so a half that was changed
or only partly copied is refused. A new build deletes the older versions' folders.

## Signing

The updater keys are the ones 1.x was released with, because they're the only ones its installs trust.
On the PC, the key is `%USERPROFILE%\.tauri\openkiwi-windows-updater.key`, and its password is in
`openkiwi-windows-updater-password.xml` next to it, which only that Windows account can decrypt.
`release:build` passes the key to Tauri's signer by path. The password is read inside the PowerShell
process that starts the signer, so it never reaches a log, a command line or our own process. The
version goes into the signature, and 2.0 refuses a file signed as another version.

This is not Windows code signing: SmartScreen still says "Unknown publisher" (decision D6).

## When something fails

- **A build or a check:** fix it and run the command again. Nothing online has changed.
- **An upload:** it leaves a draft, which nobody but the repo's owners sees. The next run refuses to go
  on and prints the command that deletes the draft.
- **A published version with a mistake in it:** its files are never replaced. Release the next version.
- **A promoted version that breaks installs:** make the one before it the latest again with
  `gh release edit v<version> --latest`. It stops the offer; installs that have updated stay on theirs.

## The Mac's half (M7.4)

`HALVES.macos` in [`build.mjs`](../../scripts/release/build.mjs) is the one place to fill in: build, sign,
notarize and staple the app, make the DMG, sign the `.app.tar.gz` with the Mac's updater key, and return
the file names. The rest (`half.json`, the checks, `latest.json`, publish, promote, status) already
handles both platforms. `tauri.release.macos.conf.json` has the Mac's public key.
