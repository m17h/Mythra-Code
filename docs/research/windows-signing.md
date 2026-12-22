# Windows code signing (decision D6)

The write-up PLAN.md owes Morgan before 2.0. Researched 2026-12-21.

## Where we are

- 1.x is **unsigned** (`Get-AuthenticodeSignature` on the installed `mythra-code.exe`: `NotSigned`). Anyone
  who downloads it from the website already clicks through SmartScreen's "Windows protected your PC".
- 2.0 ships three executables: the app shell and `mythra-spawn` (ours, unsigned) and `mythra-node.exe`
  (Node's own, already signed by the OpenJS Foundation).
- Updates through the built-in updater don't meet SmartScreen. That only happens to a file downloaded in a
  browser. Since 2.0 is a reinstall, every 1.x user sees the warning once.
- Authenticode is separate from the updater's minisign signature. Neither replaces the other, and adding
  Authenticode changes nothing about the continuity keys. The installer must be Authenticode-signed
  **before** minisign signs it. Tauri's `signCommand` runs at the right moment.

## Options

| Option | Cost | Removes the warning? | Fit |
| --- | --- | --- | --- |
| Stay unsigned | Free | No. "Unknown publisher" every time | Same as 1.x today |
| **Azure Artifact Signing** (was "Trusted Signing"; GA January 2026) | Basic tier: monthly fee, 5,000 signatures. Check the Azure calculator; the page doesn't list the price | Not at first. The warning fades as downloads build reputation, typically over several weeks. Reputation belongs to the verified publisher, so it carries across releases | Best value if Morgan qualifies |
| OV certificate from a CA | Usually a few hundred dollars a year, plus a hardware token or a cloud HSM | Same as Artifact Signing (reputation builds over time) | Works anywhere, but costs more and is fiddlier |
| EV certificate | More again | No longer skips SmartScreen; Microsoft removed that in 2024 | Not worth it now |
| Microsoft Store | Free for individuals | Yes, through the Store | A second channel with its own updater rules; doesn't help website downloads |

## Eligibility for Artifact Signing

- **Individuals: USA and Canada only.** Organizations: USA, Canada, the EU and the UK.
- Identity is verified in the Azure portal against the Azure billing account. The name must match a
  government ID exactly. Allow a few business days.
- Billing starts as soon as the signing account is created.

## How it would plug in

- `bundle.windows.signCommand` in the Tauri config calls Microsoft's `dotnet sign`, or
  `artifact-signing-cli` (the older `trusted-signing-cli` is deprecated), which Tauri's docs use but which is
  one developer's project. It signs the shell, `mythra-spawn` and the NSIS installer, and leaves
  `mythra-node.exe` alone.
- **The hook is in place, and off** (M7.2). [Releasing](../operations/releasing.md#windows-code-signing-off)
  has the steps to turn it on.
- Azure credentials come from environment variables on the release machine. As with the updater key,
  release tooling must never print or copy them.
- What's left once an account exists: install the tool, fill in its command and credentials, and try it on a
  staging build. Nothing in Alpha 1 depends on it.

## Recommendation

Sign 2.0 with Artifact Signing Basic if Morgan can verify as an individual in the US or Canada, or through
a registered business. Start the identity check early, because it takes days and reputation takes weeks.
If not, shipping unsigned like 1.x is acceptable: the warning is the same one users already click through.

**Morgan decides:** buy Artifact Signing now, or ship 2.0 unsigned and revisit later.

Sources: Microsoft Learn,
[code signing options](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options);
[Artifact Signing GA](https://techcommunity.microsoft.com/blog/microsoft-security-blog/simplifying-code-signing-for-windows-apps-artifact-signing-ga/4482789);
[Azure pricing](https://azure.microsoft.com/en-us/pricing/details/artifact-signing/);
[Tauri Windows signing](https://v2.tauri.app/distribute/sign/windows/);
[trusted-signing-cli (deprecated)](https://docs.rs/crate/trusted-signing-cli/latest).
