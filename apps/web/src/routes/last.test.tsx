// @vitest-environment happy-dom
// The app reopens where it was. When that thread is gone (deleted, or the data was reset), it opened
// on a card saying so, every time, because the gone place stayed remembered. Now that place is
// forgotten and the app goes to New thread; the same thread reached by a link still gets the card.
import { afterEach, expect, it } from "vitest";
import { lastLocation, rememberLocation, reopenAt, reopenedOnGone } from "./last.ts";

afterEach(() => localStorage.clear());

const gone = "/projects/prj_1/threads/thr_gone";

it("forgets a reopened thread that's gone, once, and only that one", () => {
  rememberLocation(gone);
  expect(reopenAt()).toBe(gone);
  expect(reopenedOnGone("/projects/prj_1/threads/thr_other")).toBe(false);
  expect(reopenedOnGone(gone)).toBe(true);
  expect(lastLocation()).toBeNull();
  // Opened again later by a link, it's not the place the app reopened on: the card shows.
  expect(reopenedOnGone(gone)).toBe(false);
});

it("leaves the remembered place alone when the user has moved on since", () => {
  rememberLocation(gone);
  reopenAt();
  rememberLocation("/inbox");
  expect(reopenedOnGone(gone)).toBe(true);
  expect(lastLocation()).toBe("/inbox");
});
