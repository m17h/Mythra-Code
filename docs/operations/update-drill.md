# The update drill

Proves on a real machine that installs move to the next version by themselves: 1.x to 2.0, and 2.0 to
2.0 (PLAN.md section 4). Run `pnpm staging:drill` whenever the updater, the installer, the shell's start
or the engine's drain has changed, and before every release. It isn't part of `pnpm check` or of any
release script. What the exact release files still need is [below](#at-release-time).

## On the PC: `pnpm staging:drill`

The staging kit ([`scripts/staging/`](../../scripts/staging/)) builds the app under an identity of its
own: "Mythra Code Staging", `com.mythra.code.staging`, data in `~/.mythra/code-staging`. Its updater
reads a feed on this machine (`http://127.0.0.1:47370/latest.json`) and trusts only a throwaway key made
for the drill, so nothing in it can reach the real app, key or feed. It installs next to the real app and
the beta, and the drill compares the size and time of every file of those two, what's directly in the real
1.x's data folders, and their registry values, before and after.

The 1.x end is the real 1.37.3, rebuilt from this repo's own history (`a50aedc4`) with the staging
identity, key and feed. Its updater, update notice and installer are 1.x's own. It runs in its own
release-QA mode (more below), which has its data in another folder. So the drill puts stand-ins where a real
1.x has its data: files in `%APPDATA%\com.mythra.code.staging` and `%LOCALAPPDATA%\com.mythra.code.staging`,
and an API key. Its window's files aren't stand-ins: 1.37.3 makes them itself, in the second of those folders.

| Step | Proves |
| --- | --- |
| Install 1.37.3; it offers 2.0.0; press its "Restart to update" | 1.x accepts 2.0's feed, signature and installer. 2.0 opens by itself and its engine starts. Its window has a folder of its own, `~/.mythra/code-staging-window`, and nothing in 1.x's two folders changes from here on (PLATFORM-044). |
| Make a project and a thread; update to 2.0.1 while something keeps opening the engine's program file | A second update works, also with Windows' own scanners in the way (PLATFORM-025). The old engine is gone, the new one runs, and the thread is still there. |
| Offer a file with another file's signature, then an old signature under a new version number | 2.0 refuses both, says why, and goes on working. |
| Start a Run command and ask for 2.0.2: **Cancel**, then **Stop them and update** | An update never stops work without asking. |
| Uninstall; install 2.0.2 again and open it | A plain uninstall keeps all of 2.0's data and all of 1.x's. The thread is still there. |
| Uninstall in the window, with its box ticked | 2.0's folders and keys go, its window's folder too. 1.x's data stays, and so does what a link in 2.0's folders points to (PLATFORM-043). |
| Install 2.0.2 once more and open it from the Start menu | A fresh install works, it's empty, and the updated app had the same files. |
| Remove everything | Nothing is left behind, and the real app, the beta and 1.x's data are as they were. |

"Works" means each time: Windows lists the new version, the window is open, the engine answers `/health`
as that version, and both the window and the tray are connected to it.

After each step that opens the app, a step of its own checks that **the window shows its screen**, since a
connected window can still be blank (PLATFORM-048):

- **What it should show:** the welcome, where 2.0 has no data yet (after 1.37.3 and after the fresh
  install): first waiting, with "Click anywhere to start" and without a sound or a click, then playing. The drill
  starts it by pressing the prompt's button the way a screen reader does. Otherwise the main window, with the drill's project in the sidebar. The drill ends the first-run setup
  itself once it has made its thread.
- **How it looks:** it takes two pictures of the window's own pixels, 0.7 seconds apart, and leaves out the edges,
  where the window's buttons are. Something other than the background has to be drawn, and in the playing welcome something
  has to move. The screen's parts have to be there too, by the names a screen reader gets. The build is a normal
  one, with no debugging port.
- **What it plays:** once the welcome has started, Windows' volume mixer has to show sound from the app's own
  processes (PLATFORM-098). That's the installed build with its real browser arguments. On a PC without a
  sound output the drill says so and goes on.
- **In front:** if another program is in front, the drill opens the app a second time, which brings its window
  forward as it does for a user. It clicks and types nothing in the page before its first screen was seen, because a click hid the bug this looks for.
- **Which way it opened:** the line under the step says whether it opened behind another window. Only then does it
  prove PLATFORM-048, so keep another program in front (the terminal is enough).
- **If it fails:** the step stops after a minute. Its log ends with what was missing at each look, and the picture in
  `shots` is the last look.

- **It takes** about 10 minutes, nearly all of it building. The first run also builds 1.37.3, which takes
  about 20 more; that installer is kept. `--reuse` skips the 2.0 builds and drills the last run's.
- **It uses the screen** and the speakers for about two minutes: the app opens, comes to the front, updates and closes by
  itself, and its messages are answered for you. If you go to another window during a check, it comes forward
  again. Pictures go to `%LOCALAPPDATA%\mythra-dev\staging\shots\`.
- **Minimize any window that runs as administrator,** such as Task Manager. Windows doesn't let a normal app come in
  front of it, and the welcome's step stops at "missing: the front".
- **Close the real app and the beta first.** Whatever they write meanwhile counts as changed in the last
  step.
- **If a step fails**, it prints its name and log and leaves everything as it was at that moment.
- **`pnpm staging:clean`** then removes all of it: the staging app and its data, the installers, the
  throwaway key and the logs.

1.37.3's release-QA mode keeps it away from the real 1.x's data, sign-ins and keychain. It also blocks its
agents, so the drill can't update a 1.x that's working.

An overlay such as RivaTuner's crashes the web view of either version now and then (PLATFORM-021). 2.0
brings its window back by itself. 1.37.3 can't, so while the drill waits for its offer it opens 1.37.3
again, as a user would, and says so.

## At release time

The staging drill can't cover three things: the real identity, the files that were actually published,
and a 1.x with an agent at work. A prerelease isn't offered to any install, and its feed address is fixed
in the app, so its installer is started by hand, the way 1.x's updater starts it.

Do this between publish and promote (M7.10), in **a second Windows account**: the files have the real
identity and would replace the real app in yours. (Windows 11 Home has no Sandbox. Settings › Accounts ›
Other users › Add account › "I don't have this person's sign-in information" › "Add a user without a
Microsoft account".)

1. Install 1.37.3 from its GitHub release and open it.
2. Download the prerelease's `MythraCode_<version>_x64-setup.exe`. In PowerShell, start it with
   `.\MythraCode_<version>_x64-setup.exe /P /UPDATE /R` and quit 1.x from its tray icon at once. 1.x's
   updater does the same two things, in that order.
3. 2.0 opens by itself, empty, and a new thread answers. 1.x's data is still on disk, and 2.0's window has its
   files in `~/.mythra/code-window`.
4. Uninstall it, install 1.37.3 again, sign in to a provider there and give an agent something long to
   do. Repeat step 2. Setup waits up to 20 seconds for 1.x to close. If it says Mythra Code is still open,
   nothing has changed: that's a finding, not damage.
5. Uninstall in Settings › Apps with the box ticked, and answer **Yes**. The `code` folders in `~/.mythra` are
   gone, `code-window` too. 1.x's data is still in both `com.kiwi.harness` folders, in `%APPDATA%` and in
   `%LOCALAPPDATA%`. Then install by double-clicking the setup, as a new user would (SmartScreen: More info ›
   Run anyway).
6. Right after promoting: install 1.37.3 once more and let it find the update and restart by itself. This
   is the only full run over the real feed, so do it first. If it fails, make 1.37.3 the latest again
   ([releasing](releasing.md#when-something-fails)).
7. Delete the account.

## If 1.x can't update to 2.0

Then a last 1.x release, **1.38.0**, tells people to download 2.0 themselves (PLAN.md section 4). It's
needed only if step 2, 4 or 6 fails in a way 2.0's own installer can't fix.

- Its source is 1.37.3's, in this repo's history: `git worktree add <folder> a50aedc4`.
- It changes the version and turns the update notice into "Download Mythra Code 2" with a link to the
  release page.
- It's signed and released with 1.x's own scripts, from the Mac, and becomes the latest release. 2.0 is
  downloaded by hand.
- 2.0 then needs a feed of its own. Both versions read the same `latest.json`, so the first 2.0 update
  offered there would also be offered to 1.x, which can't take it. The feed's address is a continuity
  value: changing it is Morgan's decision, and it has to happen before 2.0.0 is published.

## On the Mac

The same command, `pnpm staging:drill`, with the same builds, feed and checks. It needs the certificate of
[a release](releasing.md#the-macs-half) and someone logged in at the Mac, but no notarizing. Building takes about 4
minutes, and 6 more the first time for 1.37.3; the drill itself takes less than one. What's different
([`scripts/staging/mac/`](../../scripts/staging/mac/)):

- **There's no installer.** The updater replaces the app in Applications, and the new version opens. After each update
  the drill also has `codesign` check the whole app. It's removed by its bundle, and a fresh install comes from a disk image.
- **The staging builds have the test driver** (`--qa`), which releases never have. Nothing else can look into the
  app's window or answer its questions without a permission someone has to give at the Mac.
- **1.37.3 presses "Restart to update" by itself**, three seconds after it's there, for the same reason.
- **Mythra Work's part is in it:** the app is closed with `--installer-drain`, and `--installer-status` has to count
  the running work before and nothing after.
- **Whether it came back in front** is in the line under each step. After 1.x's own update it doesn't, which can't be
  changed anymore; after 2.0's it does (PLATFORM-109).
- **If the app never starts** (its process is there, uses no CPU, and wrote no log), macOS may still be waiting for an
  answer about an earlier copy in the same place. That happened after a copy was ended while macOS asked whether to
  open it, and the same build started at once from another folder. It isn't about the update.
- **The real app may stay open.** Then only its program is compared at the end, not its data.

What it can't cover is the same as on the PC. At release time, in a second account on the Mac: install 1.37.3, drag the
prerelease's app from its disk image into Applications over it, and open it. Right after promoting, let a 1.37.3
find the update by itself.
