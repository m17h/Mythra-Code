// What fills the window behind the welcome's words. THE ONE PLACE TO SWAP IT: return
// `<WelcomeScene onSettled={onSettled} />` (brand/welcome-scene) here, then delete Placeholder.tsx and
// its CSS module. A scene
//  - fills its parent, which is the whole window, under the top bar and the words;
//  - calls `onSettled` when it comes to rest: the words and Get started appear then;
//  - rests with the logo centred at `--mark-y` from the top (Welcome.module.css), above the words;
//  - may put `data-big-mark` on the logo it rests on: that one travels to the corner afterwards.
import { Placeholder } from "./Placeholder.tsx";

/** The words don't wait longer than this for a scene that hasn't settled. */
export const SETTLE_LIMIT_MS = 6000;

export function Scene({ onSettled }: { onSettled: () => void }) {
  return <Placeholder onSettled={onSettled} />;
}
