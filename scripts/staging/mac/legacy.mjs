// Runs the staging 1.37.3 on a Mac in 1.x's release-QA mode (../legacy.mjs says why). That build presses
// its own update button once it's there: nothing outside a Mac's web view can.
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exec } from "../../lib/steps.mjs";
import { workDir } from "../kit.mjs";
import { bundle } from "./app.mjs";

const profile = join(workDir, "legacy-profile");
const marker = join(profile, ".mythra-release-qa.json");

/** Only this user may open what's in the folder, or QA mode refuses it. */
function writePrivate(file, value) {
  writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
}

export async function openLegacy(step) {
  rmSync(profile, { recursive: true, force: true });
  mkdirSync(profile, { recursive: true });
  chmodSync(profile, 0o700);
  writePrivate(marker, { schemaVersion: 1, purpose: "mythra-release-qa", profileId: randomUUID() });
  const { code } = await exec(
    "/usr/bin/open",
    ["--env", `MYTHRA_RELEASE_QA_ROOT=${profile}`, bundle],
    step,
  );
  if (code !== 0) throw new Error("1.37.3 didn't open");
}

/** Asks 1.x to close, if a drill that failed left it open. */
export function closeLegacy() {
  if (!existsSync(marker)) return;
  const { profileId } = JSON.parse(readFileSync(marker, "utf8"));
  const request = { schemaVersion: 1, profileId, nonce: randomUUID(), action: "close" };
  writePrivate(join(profile, "request.json"), request);
}
