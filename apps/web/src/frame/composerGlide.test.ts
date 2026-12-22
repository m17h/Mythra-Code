import { expect, it } from "vitest";
import { followed } from "./composerGlide.ts";

// A notice under the composer must not slide a conversation that has room to spare.
it("moves the conversation only as far as following its end does", () => {
  expect(followed(2000, 500, 474)).toBe(26);
  expect(followed(2000, 474, 500)).toBe(-26);
  expect(followed(300, 500, 474)).toBe(0);
  expect(followed(490, 500, 474)).toBe(16);
});
