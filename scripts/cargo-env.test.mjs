import { describe, expect, it } from "vitest";
import { cargoTargetDir } from "./cargo-env.mjs";

describe("cargoTargetDir", () => {
  it("keeps an explicit CARGO_TARGET_DIR", () => {
    expect(cargoTargetDir({ CARGO_TARGET_DIR: "D:\\t" }, "win32", "C:\\Users\\m")).toBe("D:\\t");
  });

  it("defaults to the per-user cache folder on Windows and macOS", () => {
    expect(
      cargoTargetDir({ LOCALAPPDATA: "C:\\Users\\m\\AppData\\Local" }, "win32", "C:\\Users\\m"),
    ).toBe("C:\\Users\\m\\AppData\\Local\\mythra-dev\\cargo-target");
    expect(cargoTargetDir({}, "darwin", "/Users/m")).toBe(
      "/Users/m/Library/Caches/mythra-dev/cargo-target",
    );
  });
});
