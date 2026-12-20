// The skill picker writes a whole personal layer. A layer's list replaces the one below it, so the
// write must start from the effective list, and must keep every other personal override.
import { describe, expect, it } from "vitest";
import { nextDisabled, withDisabled } from "./skills.ts";

describe("skill picker write", () => {
  it("keeps the project's own disabled skills and the rest of the personal layer", () => {
    // The project file turns "deploy" off; the user turns "lint" off too.
    const disabled = nextDisabled(["deploy"], "lint", false);
    expect(disabled).toEqual(["deploy", "lint"]);
    const layer = withDisabled(
      { access: "ask", roles: { main: { model: "opus" } }, skills: { disabled: ["deploy"] } },
      disabled,
    );
    expect(layer).toEqual({
      access: "ask",
      roles: { main: { model: "opus" } },
      skills: { disabled: ["deploy", "lint"] },
    });
  });

  it("turns a skill back on whatever case the config used, without duplicates", () => {
    expect(nextDisabled(["Deploy", "lint"], "deploy", true)).toEqual(["lint"]);
    expect(nextDisabled(["lint"], "LINT", false)).toEqual(["LINT"]);
  });
});
