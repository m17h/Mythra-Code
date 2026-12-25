// The update drill on a Mac (docs/operations/update-drill.md): the same proof as on Windows, where the
// updater replaces the app in place instead of starting an installer, and removing the app is dragging it to
// the Trash. ../drill.mjs builds the versions, serves the feed and starts this.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { until } from "../app.mjs";
import { mainWindow, missing, PROMPT, WAITING, WELCOME } from "../drawn.mjs";
import * as engine from "../engine.mjs";
import { diskImage, manifestFor, workDir } from "../kit.mjs";
import * as app from "./app.mjs";
import * as data from "./data.mjs";
import { prepareDriver } from "./driver.mjs";
import { closeLegacy, openLegacy } from "./legacy.mjs";
import { changedOthers, others } from "./others.mjs";

const MIN = 60_000;
const PROJECT = "drill-project";

export const { shotsDir } = app;

export async function drill({ steps, feed, legacy, versions: [FIRST, SECOND, THIRD] }) {
  const note = (text) => console.log(`    ${text}`);
  const check = (ok, why) => {
    if (!ok) throw new Error(why);
  };

  /** After every step that opens the app: its window shows what it should, and isn't blank. */
  const drawn = (version, screen, shot) =>
    steps.task(`${version} shows ${screen.name}`, MIN, async (step) => {
      let behind = false;
      const seen = await until(async () => {
        const now = await app.look(step, shot);
        const wrong = missing(screen, now);
        if (wrong.length === 0) return now;
        step.log.write(`\nmissing: ${wrong.join(", ")}\n`);
        if (screen === WELCOME && now?.inFront && now.names.includes(PROMPT))
          await app.begin(PROMPT, step);
        if (now && !now.inFront) {
          behind = true;
          await app.open(step);
        }
      }, step);
      const opened = behind ? "opened behind another window, then came forward" : "in front";
      const sound = seen.sound ? ", with sound" : "";
      note(`${opened}; ${seen.drawn / 10}% of it drawn, ${seen.moved / 10}% moving${sound}`);
    });
  /** The new version runs, and Apple's tools find it whole and signed by us. */
  const updated = async (version, step) => {
    const now = await app.running(version, step);
    if (now) await app.checkSignature(step);
    return now;
  };
  const nothingLost = async () => {
    const lost = await data.lost();
    check(lost.length === 0, `gone or changed:\n${lost.join("\n")}`);
  };

  await steps.task("remove what an earlier drill left", 3 * MIN, async (step) => {
    closeLegacy();
    await app.removeEverything(step);
    prepareDriver();
  });
  const before = await steps.task("note the real app and the beta", MIN, others);
  await steps.task("put data where a real 1.x has it", MIN, data.addLegacyData);

  await app.unpack(steps, "install 1.37.3", legacy);
  const updates = `1.37.3 updates itself to ${FIRST}`;
  const first = await steps.task(updates, 4 * MIN, async (step) => {
    await app.checkSignature(step);
    feed.offer(manifestFor(FIRST));
    await openLegacy(step);
    return updated(FIRST, step);
  });
  note(`shell ${first.shell.pid}, engine ${first.engine.pid}, window and shell connected`);
  await drawn(FIRST, WAITING, "1-updated-from-1x");
  await drawn(FIRST, WELCOME, "1-updated-from-1x-plays");
  const apart = "2.0's window has files of its own, not 1.x's";
  await steps.task(apart, MIN, (step) => until(data.windowsApart, step));
  note(data.ownWindow);
  const thread = await steps.task("make a thread to keep", MIN, async (step) => {
    const folder = join(workDir, PROJECT);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "README.md"), "The update drill's project.\n");
    const made = await engine.addThread(folder, step);
    await engine.finishSetup(step);
    return made;
  });
  const kept = async (step) =>
    check((await engine.threadTitle(thread, step)) === "Update drill", "the thread is gone");

  feed.offer(manifestFor(SECOND));
  const second = await steps.task(`${FIRST} updates itself to ${SECOND}`, 4 * MIN, async (step) => {
    await app.acceptUpdate(step, "2-offer");
    const now = await updated(SECOND, step);
    check(now.engine.pid !== first.engine.pid, "the old engine is still running");
    await kept(step);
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
      await app.acceptUpdate(step);
      const error = await app.answer("OK", step, shot);
      const now = await updated(SECOND, step);
      check(now.engine.pid === second.engine.pid, "the engine was restarted");
      return error;
    });
    note(`"${said.trim().replaceAll("\n", " ")}"`);
  }

  feed.offer(manifestFor(THIRD));
  await steps.task("cancel an update while work runs", 2 * MIN, async (step) => {
    await engine.startRun(thread, step);
    await until(async () => (await engine.activeWork()) === 1, step);
    check((await app.status(step)).code === 1, "--installer-status doesn't count the work");
    await app.acceptUpdate(step);
    await app.answer("Cancel", step, "6-work-is-running");
    const now = await updated(SECOND, step);
    check(now.engine.pid === second.engine.pid, "the engine was restarted");
    check((await engine.activeWork()) === 1, "the work was stopped");
  });
  const third = await steps.task(`stop the work and update to ${THIRD}`, 4 * MIN, async (step) => {
    await app.acceptUpdate(step);
    await app.answer("Stop them and update", step);
    const now = await updated(THIRD, step);
    check((await engine.activeWork()) === 0, "the work is still running");
    await kept(step);
    return now;
  });
  note(`shell ${third.shell.pid}, engine ${third.engine.pid}, the thread is still there`);
  await drawn(THIRD, mainWindow(PROJECT), "7-third-version");

  const reopen = async (step) => {
    await app.open(step);
    return updated(THIRD, step);
  };
  await steps.task("close it as Mythra Work does, and open it again", 3 * MIN, async (step) => {
    check((await app.status(step)).code === 0, "--installer-status counts work that isn't there");
    await app.drain(step, "wait");
    check((await app.status(step)).code === 0, "--installer-status doesn't say it's closed");
    await reopen(step);
    await kept(step);
  });
  await steps.task("remove the app, which keeps all data", 2 * MIN, async (step) => {
    await app.uninstall(step);
    await nothingLost();
  });
  await app.installFrom(steps, `install ${THIRD} again`, diskImage(THIRD));
  await steps.task("the thread is still there", 3 * MIN, async (step) => {
    await reopen(step);
    await kept(step);
  });
  await drawn(`${THIRD}, installed again,`, mainWindow(PROJECT), "8-installed-again");

  await steps.task("remove the app and its data", 3 * MIN, async (step) => {
    await nothingLost();
    await app.removeEverything(step);
    prepareDriver();
  });
  await app.installFrom(steps, `install ${THIRD} fresh`, diskImage(THIRD));
  const clean = await steps.task(`${THIRD} opens for the first time`, 3 * MIN, async (step) => {
    const now = await reopen(step);
    check((await engine.projectCount(step)) === 0, "it isn't empty");
    return now;
  });
  note(`shell ${clean.shell.pid}, engine ${clean.engine.pid}, no projects`);
  await drawn(`${THIRD}, installed fresh,`, WAITING, "9-fresh-install");
  await drawn(`${THIRD}, installed fresh,`, WELCOME, "9-fresh-install-plays");

  await steps.task("remove the staging app", 3 * MIN, async (step) => {
    await app.removeEverything(step);
    check(data.leftovers().length === 0, `left behind: ${data.leftovers().join(", ")}`);
  });
  await steps.task("the real app and the beta are as they were", MIN, async (step) => {
    const { changed, compared } = await changedOthers(before, step);
    check(changed.length === 0, `changed:\n${changed.join("\n")}`);
    if (!compared) note("one of them was open, so only its program was compared, not its data");
  });
}
