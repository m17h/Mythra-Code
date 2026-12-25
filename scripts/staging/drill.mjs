// `pnpm staging:drill`: the update drill (PLAN.md section 4) on this machine, with the staging kit. A real
// 1.37.3 updates itself to 2.0, that 2.0 updates itself twice more, once with work running, and the
// last version is uninstalled, without its data and with it, and installed fresh. The app opens on
// screen by itself for about two minutes. On a Mac, mac/drill.mjs does the same with what's Mac's own.
//
//   --reuse   use the 2.0 installers of the last run instead of building this checkout's
//
// The staging app has its own identity and data, and the feed is on this machine. If a step fails,
// everything stays as it is for a look; `pnpm staging:clean` removes it all.
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { isMain } from "../lib/proc.mjs";
import { createSteps, runMain } from "../lib/steps.mjs";
import * as app from "./app.mjs";
import * as data from "./data.mjs";
import { mainWindow, showsScreen, WAITING, WELCOME } from "./drawn.mjs";
import * as engine from "./engine.mjs";
import { startFeed } from "./feed.mjs";
import { ensureBuild, ensureLegacy, IDENTITY, manifestFor, removeBuilds, workDir } from "./kit.mjs";
import { legacyOffers, legacyUpdate, openLegacy } from "./legacy-app.mjs";
import { changedOthers, others } from "./others.mjs";

const MIN = 60_000;
const [FIRST, SECOND, THIRD] = ["2.0.0", "2.0.1", "2.0.2"];
/** The name of the project's folder, and so the project's own. */
const PROJECT = "drill-project";
const shortcut = join(
  data.roaming,
  "Microsoft",
  "Windows",
  "Start Menu",
  "Programs",
  `${IDENTITY.productName}.lnk`,
);

/** Waits until `version` is installed and open, and its window and tray talk to its engine. */
const running = (version, step) =>
  app.until(async () => {
    if ((await app.installedVersion(step)) !== version) return undefined;
    const shell = (await app.processes(step)).find(
      (p) => p.version === version && p.windows.some((w) => w.class === "Tauri Window"),
    );
    const live = shell && (await engine.readyEngine());
    const works = live?.version === version && (await app.bothConnected(live.port, step));
    return works && { shell, engine: live };
  }, step);

/** Asks the running app for an update, as its tray entry does, and accepts it. */
async function acceptUpdate(step, shot) {
  await app.start(`"${app.exe}" --update`, step);
  await app.answer("Update and restart", step, shot);
}

/** The program folder's files with their sizes. */
function installedFiles() {
  return readdirSync(app.installDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((file) => `${relative(app.installDir, file)} ${statSync(file).size}`)
    .sort();
}

async function drill({ steps, feed, legacy, fresh }) {
  const note = (text) => console.log(`    ${text}`);
  const check = (ok, why) => {
    if (!ok) throw new Error(why);
  };

  /** After every step that opens the app: its window shows what it should, and isn't blank. */
  const drawn = async (version, screen, shot) => {
    const name = `${version} shows ${screen.name}`;
    const seen = await steps.task(name, MIN, (step) => showsScreen(screen, step, shot));
    const opened = seen.openedBehind
      ? "opened behind another window, then came forward"
      : "in front";
    const sound = seen.sound < 0 ? "no sound output on this PC" : `sound at ${seen.sound / 10}%`;
    note(`${opened}; ${seen.drawn / 10}% of it drawn, ${seen.moved / 10}% moving; ${sound}`);
  };

  await steps.task("remove what an earlier drill left", 3 * MIN, app.removeEverything);
  const before = await steps.task("note the real app and the beta", MIN, others);
  await steps.task("put data where a real 1.x has it", MIN, data.addLegacyData);
  const nothingLost = async () => {
    const lost = await data.lost();
    check(lost.length === 0, `gone or changed:\n${lost.join("\n")}`);
  };

  await app.install(steps, "install 1.37.3", legacy);
  const crashes = await steps.task(`1.37.3 offers ${FIRST}`, 3 * MIN, async (step) => {
    feed.offer(manifestFor(FIRST));
    await openLegacy(step);
    const again = await legacyOffers(FIRST, step);
    await app.capture("1-legacy-offers-the-update", step);
    return again;
  });
  if (crashes) note(`its web view crashed ${crashes}x, and it was opened again, as a user would`);
  const first = await steps.task(`1.37.3 updates itself to ${FIRST}`, 4 * MIN, async (step) => {
    await legacyUpdate();
    return running(FIRST, step);
  });
  note(`shell ${first.shell.pid}, engine ${first.engine.pid}, window and tray connected`);
  await drawn(FIRST, WAITING, "2-updated-from-1x");
  await drawn(FIRST, WELCOME, "2-updated-from-1x-plays");
  const apart = "2.0's window has files of its own, not 1.x's";
  await steps.task(apart, MIN, (step) => app.until(data.windowsApart, step));
  note(data.ownWindow);
  const thread = await steps.task("make a thread to keep", MIN, async (step) => {
    const folder = join(workDir, PROJECT);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "README.md"), "The update drill's project.\n");
    const made = await engine.addThread(folder, step);
    await engine.finishSetup(step);
    return made;
  });

  feed.offer(manifestFor(SECOND));
  const updating = `${FIRST} updates itself to ${SECOND} while its files are scanned`;
  const second = await steps.task(updating, 4 * MIN, async (step) => {
    const now = await app.whileScanned(step, async () => {
      await acceptUpdate(step, "2-offer");
      return running(SECOND, step);
    });
    check(now.engine.pid !== first.engine.pid, "the old engine is still running");
    check((await engine.threadTitle(thread, step)) === "Update drill", "the thread is gone");
    return now;
  });
  note(`shell ${second.shell.pid}, engine ${second.engine.pid}, the thread is still there`);
  await drawn(SECOND, mainWindow(PROJECT), "3-second-version");

  const [platform] = Object.keys(manifestFor(THIRD).platforms);
  const swapped = manifestFor(THIRD);
  swapped.platforms[platform].signature = manifestFor(SECOND).platforms[platform].signature;
  const relabelled = { ...manifestFor(THIRD), version: "2.0.9" };
  for (const [what, offer, shot] of [
    ["a file its signature isn't for", swapped, "4-refused-file"],
    ["an old signature under a new version", relabelled, "5-refused-version"],
  ]) {
    const said = await steps.task(`${SECOND} refuses ${what}`, 2 * MIN, async (step) => {
      feed.offer(offer);
      await acceptUpdate(step);
      const error = await app.answer("OK", step, shot);
      const now = await running(SECOND, step);
      check(now.engine.pid === second.engine.pid, "the engine was restarted");
      return error;
    });
    note(`"${said.text.trim()}"`);
  }

  feed.offer(manifestFor(THIRD));
  await steps.task("cancel an update while work runs", 2 * MIN, async (step) => {
    await engine.startRun(thread, step);
    await app.until(async () => (await engine.activeWork()) === 1, step);
    await acceptUpdate(step);
    await app.answer("Cancel", step, "6-work-is-running");
    const now = await running(SECOND, step);
    check(now.engine.pid === second.engine.pid, "the engine was restarted");
    check((await engine.activeWork()) === 1, "the work was stopped");
  });
  const third = await steps.task(`stop the work and update to ${THIRD}`, 4 * MIN, async (step) => {
    await acceptUpdate(step);
    await app.answer("Stop them and update", step);
    const now = await running(THIRD, step);
    check((await engine.activeWork()) === 0, "the work is still running");
    check((await engine.threadTitle(thread, step)) === "Update drill", "the thread is gone");
    return now;
  });
  note(`shell ${third.shell.pid}, engine ${third.engine.pid}, the thread is still there`);
  await drawn(THIRD, mainWindow(PROJECT), "7-third-version");
  const updated = installedFiles();

  const open = async (step) => {
    await app.start(`explorer.exe "${shortcut}"`, step);
    return running(THIRD, step);
  };
  await steps.task("uninstall, which keeps all data", 3 * MIN, async (step) => {
    await data.addOwnData();
    await app.uninstall(step);
    const kept = await data.ownData();
    check(kept.length === data.ALL_OWN_DATA, `2.0 has only ${kept.join(", ")}`);
    await nothingLost();
  });
  await app.install(steps, `install ${THIRD} again`, fresh);
  await steps.task("the thread is still there", 3 * MIN, async (step) => {
    await open(step);
    check((await engine.threadTitle(thread, step)) === "Update drill", "the thread is gone");
  });
  await drawn(`${THIRD}, installed again,`, mainWindow(PROJECT), "8-installed-again");
  const deleting = "uninstall and delete 2.0's data, which keeps 1.x's";
  const asked = await steps.task(deleting, 4 * MIN, async (step) => {
    const shots = { page: "9-uninstall", question: "10-delete-the-data", done: "11-uninstalled" };
    const said = await app.uninstallWithData(step, shots);
    const left = await data.ownData();
    check(left.length === 0, `2.0 still has ${left.join(", ")}`);
    await nothingLost();
    return said;
  });
  note(`the box: "${asked.box}"`);
  await app.install(steps, `install ${THIRD} fresh`, fresh);
  const clean = await steps.task(`${THIRD} opens from the Start menu`, 3 * MIN, async (step) => {
    const now = await open(step);
    check((await engine.projectCount(step)) === 0, "it isn't empty");
    await nothingLost();
    return now;
  });
  note(`shell ${clean.shell.pid}, engine ${clean.engine.pid}, no projects`);
  await drawn(`${THIRD}, installed fresh,`, WAITING, "12-fresh-install");
  await drawn(`${THIRD}, installed fresh,`, WELCOME, "12-fresh-install-plays");
  const extra = updated.filter((file) => !installedFiles().includes(file));
  note(
    extra.length
      ? `the updates left files a fresh install doesn't have:\n      ${extra.join("\n      ")}`
      : "the updated app had exactly the files of a fresh install",
  );

  await steps.task("remove the staging app", 3 * MIN, async (step) => {
    await app.removeEverything(step);
    check(data.leftovers().length === 0, `left behind: ${data.leftovers().join(", ")}`);
  });
  await steps.task("the real app and the beta are as they were", MIN, async (step) => {
    const changed = await changedOthers(before, step);
    check(changed.length === 0, `changed:\n${changed.join("\n")}`);
  });
}

async function main() {
  const { values } = parseArgs({ options: { reuse: { type: "boolean", default: false } } });
  const steps = createSteps({ logDir: join(workDir, "logs", "drill") });
  if (!values.reuse) removeBuilds();
  const legacy = await ensureLegacy(steps);
  await ensureBuild(steps, FIRST);
  await ensureBuild(steps, SECOND);
  const fresh = await ensureBuild(steps, THIRD);
  const mac = process.platform === "darwin" && (await import("./mac/drill.mjs"));
  const feed = await startFeed();
  try {
    if (mac) await mac.drill({ steps, feed, legacy, versions: [FIRST, SECOND, THIRD] });
    else await drill({ steps, feed, legacy, fresh });
  } finally {
    await feed.close();
  }
  console.log(
    `\nThe drill passed. Pictures: ${(mac || app).shotsDir}\nRemove the kit: pnpm staging:clean`,
  );
}

if (isMain(import.meta.url)) await runMain(main);
