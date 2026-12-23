/**
 * Leaving a page whose project or thread was just removed: the page clears over the next one while
 * its rows leave the sidebar (projectsGlide.tsx), instead of being cut.
 * What fades is a still copy, so the next page is there, and works, from its first frame.
 */
const FADE_MS = 200;
/** A hidden window draws no frames, so it doesn't wait for one longer than this. */
const HIDDEN_MS = 100;

/**
 * Drawing the next page can hold the window up for a moment, so what starts now (the dialog leaving,
 * the rows) gets its first frame on screen before it, and keeps moving meanwhile.
 */
const firstFrame = () =>
  new Promise<void>((drawn) => {
    const limit = setTimeout(drawn, HIDDEN_MS);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        clearTimeout(limit);
        drawn();
      }),
    );
  });

export async function fadeViewTo(go: () => Promise<void>) {
  const view = document.querySelector<HTMLElement>("main");
  const page = view?.firstElementChild;
  if (!view || !page) return go();
  const still = document.createElement("div");
  still.inert = true;
  still.setAttribute("aria-hidden", "true");
  Object.assign(still.style, { position: "absolute", inset: "0", background: "var(--bg-content)" });
  const copy = page.cloneNode(true) as HTMLElement;
  still.append(copy);
  // A copy starts scrolled to the top, and its fields empty.
  const scrolled = [page, ...page.querySelectorAll("*")].map((el) => el.scrollTop);
  const typed = [...page.querySelectorAll("textarea")].map((el) => el.value);
  view.append(still);
  [copy, ...copy.querySelectorAll("*")].forEach((el, i) => {
    if (scrolled[i]) el.scrollTop = scrolled[i];
  });
  copy.querySelectorAll("textarea").forEach((el, i) => {
    el.value = typed[i] ?? "";
  });
  try {
    await firstFrame();
    await go();
  } finally {
    const fade = still.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: FADE_MS,
      easing: "ease-out",
      fill: "both",
    });
    fade.onfinish = () => still.remove();
  }
}
