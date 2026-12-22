// Runs before the first paint, so the saved light or dark mode never flashes the other one.
// It is a file, not an inline script, because the desktop CSP allows no inline script.
// It copies only what decides the first frame's colours; src/theme/persist.ts applies the rest
// (and validates everything) as soon as the app loads. Keep the key in step with persist.ts.
(() => {
  try {
    const saved = JSON.parse(localStorage.getItem("mythra.appearance.v1") || "{}");
    const el = document.documentElement;
    if (saved.mode === "light" || saved.mode === "dark") el.setAttribute("data-mode", saved.mode);
    if (/^[a-z]{1,16}$/.test(saved.theme)) el.setAttribute("data-theme", saved.theme);
    if (/^[a-z]{1,16}$/.test(saved.accent)) el.setAttribute("data-accent", saved.accent);
    if (saved.motion === "full" || saved.motion === "reduced") {
      el.setAttribute("data-motion", saved.motion);
    }
  } catch {
    // Nothing saved, or storage is blocked: index.html's default mode stays.
  }
})();
