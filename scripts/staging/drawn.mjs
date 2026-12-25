// Whether the app's window really shows its screen. A connected window can still be blank: the welcome
// once waited, in front of the user, for news that never came (PLATFORM-048). So the drill looks at the
// window's own pixels and at what a screen reader would find in it. The app is built as it's released:
// there's no debugging port, and no click or key goes to the page before its first screen is seen, since either
// one hid that bug.
import { begin, exe, look, start, until } from "./app.mjs";

/** Each screen by the names of its parts, and whether something on it moves and is heard. */
export const PROMPT = "Click anywhere to start";
export const WAITING = {
  name: "its welcome, waiting for a click",
  has: ["Set up Mythra Code", PROMPT],
  moves: false,
  plays: false,
  // Only the prompt: the water round it is nearly one colour.
  drawn: 1,
};
/** Once the prompt was pressed, as a screen reader presses it: the scene, with its music (PLATFORM-098). */
export const WELCOME = {
  name: "its welcome, with its music",
  has: ["Set up Mythra Code"],
  hasNot: PROMPT,
  moves: true,
  plays: true,
};
/** The app itself, with the drill's project in its sidebar, and the setup no longer over it. */
export const mainWindow = (project) => ({
  name: "its main window",
  has: ["Sidebar", "New thread", "Conversation", project],
  hasNot: "Set up Mythra Code",
  moves: false,
  plays: false,
});
/**
 * The least that's drawn, moving and heard, in thousandths. Pencil lines are little; blank is 0 of both.
 * The sound is -1 on a PC without an output, where nothing can play.
 */
const DRAWN = 5;
const MOVED = 1;
const HEARD = 1;

/** What's missing from `seen` (one `look`) for `screen` to be there. Empty when it is. */
export function missing(screen, seen) {
  if (!seen) return ["a window"];
  const wrong = screen.has.filter((name) => !seen.names.includes(name)).map((name) => `"${name}"`);
  if (seen.names.includes(screen.hasNot)) wrong.push(`the end of "${screen.hasNot}"`);
  if (!seen.inFront) wrong.push("the front");
  if (seen.drawn < (screen.drawn ?? DRAWN)) wrong.push("anything drawn: the window is blank");
  if (screen.moves && seen.moved < MOVED) wrong.push("anything moving");
  if (screen.plays && seen.sound >= 0 && seen.sound < HEARD) wrong.push("any sound");
  return wrong;
}

/**
 * Waits until the window is in front and shows `screen`. When another program is in front, the app is
 * opened again, which brings its window forward the way it does for a user. Returns what was seen.
 */
export async function showsScreen(screen, step, shot) {
  let openedBehind = false;
  return until(async () => {
    const seen = await look(step, shot);
    const wrong = missing(screen, seen);
    if (wrong.length === 0) return { ...seen, openedBehind };
    step.log.write(`\nmissing: ${wrong.join(", ")}\n`);
    if (screen === WELCOME && seen?.inFront && seen.names.includes(PROMPT))
      await begin(PROMPT, step);
    if (seen && !seen.inFront) {
      openedBehind = true;
      await start(`"${exe}"`, step);
    }
  }, step);
}
