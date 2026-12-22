// Runs the staging 1.37.3 in 1.x's release-QA mode (legacy.mjs says why) and presses its own update
// button, through WebView2's DevTools port.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exec } from "../lib/steps.mjs";
import { exe, press, processes, start, until } from "./app.mjs";
import { workDir } from "./kit.mjs";

const DEVTOOLS_PORT = 47_372;
const profile = join(workDir, "legacy-profile");

// QA mode insists on a folder only this user can open.
const PROTECT = `
$ErrorActionPreference = 'Stop'
$folder = Get-Item -LiteralPath $env:MYTHRA_DRILL_PROFILE
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl.SetOwner($me)
foreach ($sid in $me.Value, 'S-1-5-18', 'S-1-5-32-544') {
  $who = New-Object Security.Principal.SecurityIdentifier $sid
  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule $who, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
}
$folder.SetAccessControl($acl)
`;

export async function openLegacy(step) {
  rmSync(profile, { recursive: true, force: true });
  mkdirSync(profile, { recursive: true });
  const env = { ...process.env, MYTHRA_DRILL_PROFILE: profile };
  delete env.PSModulePath;
  const args = ["-NoProfile", "-NonInteractive", "-Command", PROTECT];
  const { code } = await exec("powershell.exe", args, { ...step, env });
  if (code !== 0) throw new Error("couldn't make 1.x's QA profile");
  const marker = { schemaVersion: 1, purpose: "mythra-release-qa", profileId: randomUUID() };
  writeFileSync(join(profile, ".mythra-release-qa.json"), JSON.stringify(marker));
  const set = [
    `set "MYTHRA_RELEASE_QA_ROOT=${profile}"`,
    `set "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=${DEVTOOLS_PORT}"`,
  ];
  await start(`cmd.exe /d /s /c "${set.join("&& ")}&& start "" "${exe}""`, step);
}

/** Asks 1.x to close, if a drill that failed left it open. */
export function closeLegacy() {
  const marker = join(profile, ".mythra-release-qa.json");
  if (!existsSync(marker)) return;
  const { profileId } = JSON.parse(readFileSync(marker, "utf8"));
  const request = { schemaVersion: 1, profileId, nonce: randomUUID(), action: "close" };
  writeFileSync(join(profile, "request.json"), JSON.stringify(request));
}

/** Runs `expression` in 1.x's page. `undefined` while there's no page to ask. */
async function evaluate(expression) {
  const list = await fetch(`http://127.0.0.1:${DEVTOOLS_PORT}/json/list`).catch(() => undefined);
  const page = (await list?.json())?.find((target) => target.type === "page");
  if (!page) return undefined;
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  try {
    return await new Promise((done, fail) => {
      socket.onerror = () => fail(new Error("1.x's page closed the DevTools connection"));
      socket.onclose = socket.onerror;
      socket.onopen = () => {
        const params = { expression, returnByValue: true };
        socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params }));
      };
      socket.onmessage = ({ data }) => done(JSON.parse(data).result?.result?.value);
    });
  } finally {
    socket.onclose = null;
    socket.close();
  }
}

const webViewRuns = () =>
  fetch(`http://127.0.0.1:${DEVTOOLS_PORT}/json/version`).then(
    () => true,
    () => false,
  );

/**
 * Waits until 1.x says `version` is available. When an overlay crashes its web view, 1.x stays dead, so
 * it's closed and opened again, as its user would. Returns how often that was needed.
 */
// quirk: PLATFORM-021
export async function legacyOffers(version, step) {
  const offered = `document.body.innerText.includes("Mythra Code ${version} is available")`;
  let crashes = 0;
  let opened = false;
  await until(async () => {
    const runs = await webViewRuns();
    if (opened && !runs) {
      crashes++;
      step.log.write("\n1.x's web view has crashed: closing 1.x and opening it again\n");
      await until(async () => {
        if ((await processes(step)).length === 0) return true;
        // It misses a request that comes before it's listening, and asks only about a dead page.
        closeLegacy();
        await press("Close without saving", step);
      }, step);
      await openLegacy(step);
    }
    opened = runs;
    // A page that crashes while it's asked shows up in the next round.
    return runs && evaluate(offered).catch(() => false);
  }, step);
  return crashes;
}

/** Presses "Restart to update" in that notice. */
export async function legacyUpdate() {
  const pressed = await evaluate(`(() => {
    const button = [...document.querySelectorAll("button")]
      .find((b) => b.textContent.trim() === "Restart to update");
    button?.click();
    return Boolean(button);
  })()`);
  if (!pressed) throw new Error("1.x shows no Restart to update button");
}
