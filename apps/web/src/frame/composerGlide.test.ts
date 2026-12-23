import { expect, it } from "vitest";
import { followed, movedUp } from "./conversationGlide.ts";

// A notice under the composer must not slide a conversation that has room to spare.
it("moves the conversation only as far as following its end does", () => {
  expect(followed({ content: 2000, view: 500 }, { content: 2000, view: 474 })).toBe(26);
  expect(followed({ content: 2000, view: 474 }, { content: 2000, view: 500 })).toBe(-26);
  expect(followed({ content: 300, view: 500 }, { content: 300, view: 474 })).toBe(0);
  expect(followed({ content: 490, view: 500 }, { content: 490, view: 474 })).toBe(16);
  // An answered card's record joins the conversation in the same frame.
  expect(followed({ content: 2000, view: 300 }, { content: 2036, view: 500 })).toBe(-164);
});

// Answering a request while reading further up must neither move the text nor drop it at once.
it("leaves a conversation you scrolled up in place, unless its end comes into view", () => {
  const was = { view: 300, content: 2000, bottom: 300, following: false, scrolled: 900 };
  const now = { ...was, view: 500 };
  expect(movedUp(was, now)).toBe(0);
  expect(movedUp({ ...was, scrolled: 1640 }, now)).toBe(-140);
});

// Reopening a long thread with a message queued slid all of it past, from its first message to its last.
it("doesn't slide a conversation that has just loaded", () => {
  const was = { view: 500, content: 0, bottom: 500, following: true, scrolled: 0 };
  expect(movedUp(was, { ...was, view: 470, content: 27_000 })).toBe(0);
  expect(movedUp({ ...was, content: 27_000 }, { ...was, view: 470, content: 27_036 })).toBe(66);
});
