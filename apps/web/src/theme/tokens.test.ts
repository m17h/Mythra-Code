import { expect, it } from "vitest";
import { toNumber } from "./tokens.ts";

// The build's CSS minifier writes 170ms as .17s. Read as 0.17 ms, every exit and every slide the app
// times itself was over at once in the packaged app, and only there.
it("reads a duration the same in the source and in the production build", () => {
  expect(["170ms", ".17s", "1ms", "0s", "256px", ""].map(toNumber)).toEqual([
    170, 170, 1, 0, 256, 0,
  ]);
});
