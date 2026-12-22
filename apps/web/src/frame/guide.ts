// The user guide (docs/guide/), from Settings › General and Ctrl+K. It opens in the user's own browser,
// through the app like a link in Run's output, so it's there when the engine isn't. Mythra never
// loads it itself.
import { openLink } from "../drawer/data.ts";

export const GUIDE_URL = "https://github.com/m17h/Mythra-Code/blob/main/docs/guide/README.md";

/** Opens the guide, or one of its pages ("providers"). */
export const openGuide = (page = "README") =>
  openLink({
    kind: "url",
    text: "User guide",
    target: GUIDE_URL.replace("README.md", `${page}.md`),
  });
