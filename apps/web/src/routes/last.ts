const LAST_KEY = "mythra.last.v1";

/** Remembers the thread on screen, so the app opens on it next time (no splash, no detour). */
export function rememberLocation(href: string) {
  try {
    localStorage.setItem(LAST_KEY, href);
  } catch {
    // Storage blocked: the app opens on New thread instead.
  }
}

export function lastLocation(): string | null {
  try {
    const href = localStorage.getItem(LAST_KEY);
    return href && /^\/projects\/[^/]+\/threads\/[^/]+$/.test(href) ? href : null;
  } catch {
    return null;
  }
}
