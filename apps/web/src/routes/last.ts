const LAST_KEY = "mythra.last.v1";
const PLACE = /^\/(inbox|projects\/[^/]+\/threads\/[^/]+)$/;

/**
 * Remembers the thread on screen, or the Inbox, so the app opens there next time (no splash, no
 * detour). Any other page (a Receipt, a plan) leaves the one you were on before it.
 */
export function rememberLocation(href: string) {
  if (!PLACE.test(href)) return;
  try {
    localStorage.setItem(LAST_KEY, href);
  } catch {
    // Storage blocked: the app opens on New thread instead.
  }
}

export function lastLocation(): string | null {
  try {
    const href = localStorage.getItem(LAST_KEY);
    return href && PLACE.test(href) ? href : null;
  } catch {
    return null;
  }
}
