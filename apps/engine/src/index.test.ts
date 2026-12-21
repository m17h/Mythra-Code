import { describe, expect, it } from "vitest";
import { wiredPackages } from "./index.ts";

// Guards the toolchain itself: workspace packages resolve from source through their
// `exports` entry under Vitest, the same way the engine bundle will see them.
describe("engine wiring", () => {
  it("resolves every workspace package it depends on", () => {
    expect(wiredPackages()).toHaveLength(10);
    for (const name of wiredPackages()) expect(name).toMatch(/^@mythra\//);
  });
});
