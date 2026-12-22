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

/** The place the app reopened on, until it's found gone or forgotten. */
let reopened: string | null = null;

/**
 * The app reopened on a thread the engine no longer has (deleted, or another engine's data): it goes
 * to New thread instead of a card about it, and forgets the place. True when that's what happened.
 */
export function reopenedOnGone(href: string): boolean {
  if (reopened === null || reopened !== href) return false;
  reopened = null;
  try {
    if (localStorage.getItem(LAST_KEY) === href) localStorage.removeItem(LAST_KEY);
  } catch {
    // Storage blocked: nothing was kept anyway.
  }
  return true;
}

/** Where the app reopens: the remembered place, noted so a gone thread can be told from a link. */
export function reopenAt(): string | null {
  reopened = lastLocation();
  return reopened;
}

export function lastLocation(): string | null {
  try {
    const href = localStorage.getItem(LAST_KEY);
    return href && PLACE.test(href) ? href : null;
  } catch {
    return null;
  }
}
