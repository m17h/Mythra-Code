# Releasing

How a version of Mythra Code goes out (PLAN.md section 4). Each machine builds and signs its own half;
one of them then publishes both. The scripts are in [`scripts/release/`](../../scripts/release/). They
build, sign, upload and publish, and run no tests: run `pnpm check` and the
[update drill](update-drill.md) before you start. Every step has a hard time limit, and one that hits
it stops and prints its name and its log.

2.0.0, 2.0.1 and 2.1.0 went out with them.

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
   Then check the app's About page in Mythra Work: compare `mythra-code/about.json` in
   `C:\Users\puzzl\.t3\projects\mythra-about` ([m17h/Mythra-About](https://github.com/m17h/Mythra-About))
   with what this release changes: features, platforms, requirements, and UI the screenshots show. If
   it needs changes, update it as [the agent rules](../../AGENTS.md#mythra-works-about-page) describe,
   with `"appliesFrom": "<version>"`; run `npm run about -- check C:\Users\puzzl\.t3\projects\mythra-about`
   from `C:\Users\puzzl\.t3\projects\mythra-work`, then commit and push Mythra-About's `main`. If
   nothing needs to change, say so in the release report.
   A version with a suffix, such as `2.0.0-rc.1`, can be published but never promoted.
2. **Commit and push.** Both halves must come from the same commit, and it must be on GitHub for the
   tag to point at. Pushing stays disabled until Morgan says so (M7.9).
3. **Build** on each machine: `pnpm release:build`. The Mac needs [a little more](#the-macs-half).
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

**GitHub sign-in:** the release needs Mythra's OAuth App in `.mythra-dev/github-oauth.json` in your home folder on each
machine (`apps/desktop/README.md`). Without it `release:build` still works, but ends with a warning, and users of that
build can't sign in to GitHub.

## Signing

The updater keys are the ones 1.x was released with, because they're the only ones its installs trust.
On the PC, the key is `%USERPROFILE%\.tauri\openkiwi-windows-updater.key`, and its password is in
`openkiwi-windows-updater-password.xml` next to it, which only that Windows account can decrypt.
`release:build` passes the key to Tauri's signer by path. The password is read inside the PowerShell
process that starts the signer, so it never reaches a log, a command line or our own process. The
version goes into the signature, and 2.0 refuses a file signed as another version.

This only protects updates. Someone who downloads the setup still gets SmartScreen's "Unknown publisher",
as with 1.x.

### Windows code signing (off)

Signing the programs for Windows too (Authenticode) would make that warning fade. Morgan hasn't decided on
it yet (D6, [options and cost](../research/windows-signing.md)). The hook is there and off:
`bundle.windows.signCommand` is `null` in `apps/desktop/src-tauri/tauri.release.windows.conf.json`. Betas and
staging builds don't read that file, so they stay unsigned.

To turn it on, once there's an account and its tool is installed on the PC:

1. Put the tool's command there. `%1` stands for the file. For Azure Artifact Signing:

   ```json
   "signCommand": {
     "cmd": "artifact-signing-cli",
     "args": ["-e", "<endpoint>", "-a", "<account>", "-c", "<profile>", "-d", "Mythra Code", "%1"]
   }
   ```

   Tauri's docs use this tool. It's one developer's project, not Microsoft's, and it gets the credentials.
   Microsoft's own is `dotnet sign`.

2. Before `pnpm release:build`, set the tool's credentials as environment variables (for this one
   `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` and `AZURE_TENANT_ID`). They never go into the config, which is
   committed. The scripts hand their environment on and print none of it.
3. Set `TAURI_WINDOWS_SIGNTOOL_PATH` to
   `C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\signtool.exe` as well. Tauri asks `signtool`
   which files are signed already, and on this PC it looks for it in a folder that doesn't exist ("SignTool
   not found").

Tauri then runs the command while it packages, and a command that fails stops the build. That's 11 files:
the app, `mythra-spawn`, two of node-pty's, NSIS's five plugins, the uninstaller, and last the setup. Node and
the other programs their own makers have signed are left alone. The engine's `.node` modules stay unsigned,
because Tauri only signs `.exe` and `.dll` files.

`release:build` makes the updater's signature after that, from the finished setup. It has to be in this
order, because signing for Windows changes the file; the other way round, `release:build` stops at "check the
signature".

No real certificate has been used yet. On 2026-12-21 a staging build ran with a stand-in that marks files
instead of signing them: those 11 files were marked, the updater's signature was right for the marked setup,
and the app installed and ran.

## When something fails

- **A build or a check:** fix it and run the command again. Nothing online has changed.
- **An upload:** it leaves a draft, which nobody but the repo's owners sees. The next run refuses to go
  on and prints the command that deletes the draft.
- **A published version with a mistake in it:** its files are never replaced. Release the next version.
- **A promoted version that breaks installs:** make the one before it the latest again with
  `gh release edit v<version> --latest`. It stops the offer; installs that have updated stay on theirs.

## The Mac's half

`pnpm release:build` on the Mac builds the app, signs everything in it, has Apple notarize it and staples the answer
to it. Then it makes the disk image, which is signed, notarized and stapled too, packs the same app for the updater,
and signs that archive with the updater's key. It takes about 4 minutes when Apple is quick (it has up to 45 for each
of the two). The scripts are in [`macos-sign.mjs`](../../apps/desktop/scripts/macos-sign.mjs).

It takes everything from the Mac's login keychain, and prints none of it:

| What | Where |
| --- | --- |
| Apple's certificate | "Developer ID Application: …", found by itself |
| Who asks Apple to notarize | the profile `mythra-notary`, made once with `xcrun notarytool store-credentials mythra-notary` |
| The updater's key | `~/.tauri/openkiwi-updater.key`, with its password in the item `com.openkiwi.updater-signing` |

The first step fails within a minute if the certificate or the profile isn't there. **Over SSH the login keychain is
locked**: run `security unlock-keychain ~/Library/Keychains/login.keychain-db` first, in the same session.

An old pnpm on the Mac can't switch itself to the version `package.json` names ("Failed to switch pnpm"). Put that version
in a folder of its own and first on the PATH: `npm install -g --prefix <folder> pnpm@<version>`.

To check a finished half: `spctl -a -t open --context context:primary-signature -vv <dmg>` and, on the app in it,
`spctl -a -t exec -vv <app>` both say `source=Notarized Developer ID`; `syspolicy_check distribution <app>` says it's ready.

Copy the folder `~/Library/Caches/mythra-dev/release/<version>/macos` to the PC's
`%LOCALAPPDATA%\mythra-dev\release\<version>\`, for example with `scp -r`.
