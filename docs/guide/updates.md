# Updates

## Update Mythra Code

Mythra looks for a new version when it opens, and every six hours. It never updates by itself.

1. When there's a new version, press **Update to** in **Settings › Updates**, or in the menu of Mythra's icon
   beside the clock on Windows, or in the menu bar on a Mac.
2. Press **Update and restart**.
3. If agents are working, choose **Wait, then update** to let them finish first, for up to ten minutes. With
   **Stop them and update** they stop now and show as interrupted. You can carry on in their threads
   afterwards.

To look right away, press **Check for updates** in either place. Before it installs an update, Mythra checks
that it really comes from us.

## Update Claude Code and Codex

**Settings › Updates** also shows which Claude Code and Codex you have, and whether there's a newer one. Press
**Update** beside it. Mythra updates it the way you installed it: with its own installer, npm, Homebrew or
WinGet. The new version is in use from your next message.

- **If agents are working**, Mythra tells you first. With the program's own installer they can finish on the old
  version. With npm, Homebrew or WinGet the update has to wait for them.
- **If it doesn't work**, the row says why, and shows what the update printed and the command to run yourself.
- **If there's no Update button**, open the row. Some installs need administrator rights, or Mythra can't tell how
  they were made. Those you update yourself.

## Coming from 1.x

2.0 is a new app that takes the place of 1.x. 1.x offers it like any other update.

**Your threads, projects, settings and keys don't come along.** They stay on your computer, untouched, but 2.0
can't open them. So before you update:

- let running agents finish;
- copy anything you still need out of your old threads.

After the update, Mythra Code opens on a short setup that says "Welcome to the new Mythra Code". It plays a short
animated scene with music first, then takes you through the next steps. You can leave it with **Finish later** and
do them yourself:

1. Open **Settings › Providers**. If Claude Code and Codex say **Ready**, you're ready. If one says
   **Needs sign-in**, press **Sign in** beside it. See [Sign in, or sign in again](providers.md#sign-in-or-sign-in-again).
2. Add your API keys again.
3. Press **Add project** for each of your projects. Your project folders haven't changed.

2.0 needs a Mac with Apple silicon, so it isn't offered on an Intel Mac. 1.x keeps working there.

**On a Mac, 2.0 needs macOS 14.5 or later.** 1.x can't tell which macOS you have, so it offers 2.0 on an older
one too. If you update there, 2.0 won't open until you update macOS. So check first: open the Apple menu and
choose **About This Mac**. If it's older than 14.5, update macOS in **System Settings › General › Software
Update** before you update Mythra, or stay on 1.x for now.

The first time 2.0 opens on a Mac, macOS may ask whether you're sure you want to open an app downloaded from the
Internet. Choose **Open**.

What's new, and what's gone, is in the [release notes](../releases/2.0.0.md).

## Uninstall

**On a Mac:** quit Mythra and drag it from Applications to the Trash. Your threads, settings and keys stay on
your computer, in case you come back. [Delete your data](privacy.md#delete-your-data) says how to delete them
too.

**On Windows:**

1. Quit Mythra. In Windows, open **Settings › Apps › Installed apps**, find Mythra Code and choose
   **Uninstall**.
2. To delete your data as well, tick **Also delete my Mythra Code 2 threads, settings and keys (1.x data is
   kept)**. Mythra asks once more before it deletes anything.

If you leave that box empty, your threads, your keys and Mythra's copies of your projects stay on your
computer, in case you come back. Everything from 1.x stays either way.
[Delete your data](privacy.md#delete-your-data) lists what the box deletes.
