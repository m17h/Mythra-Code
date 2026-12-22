const LAST_KEY = "mythra.last.v1";
const THREAD = /^\/projects\/[^/]+\/threads\/[^/]+$/;

/**
 * Remembers the thread on screen, so the app opens on it next time (no splash, no detour). A page
 * that isn't a thread (a Receipt, a plan) leaves the thread you were on before it.
 */
export function rememberLocation(href: string) {
  if (!THREAD.test(href)) return;
  try {
    localStorage.setItem(LAST_KEY, href);
  } catch {
    // Storage blocked: the app opens on New thread instead.
  }
}

export function lastLocation(): string | null {
  try {
    const href = localStorage.getItem(LAST_KEY);
    return href && THREAD.test(href) ? href : null;
  } catch {
    return null;
  }
}
