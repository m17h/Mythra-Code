// mythra_show's description tells agents which CSS variables and classes a page can use, and the web
// app's frame provides them. They're in different packages, so a rename in one would leave agents
// writing pages with colours that don't exist.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

it("offers agents only the variables and classes a visual's frame has", () => {
  const described = read("apps/engine/src/mcp/descriptions.ts").match(
    /\n {2}mythra_show:[\s\S]*?\n {2}mythra_run_start:/,
  )?.[0];
  const frame = read("apps/web/src/visuals/base.ts");
  const tokens = read("apps/web/src/styles/tokens.css");
  const names = [...new Set(described?.match(/--[a-z]+(?:-[a-z0-9]+)*/g))];
  expect(names.length).toBeGreaterThan(15);
  for (const name of names) {
    expect(frame, name).toMatch(new RegExp(`[ "]${name.slice(2)}[ "]`));
    expect(tokens, name).toContain(`${name}:`);
  }
  const classes = [...new Set(described?.match(/\bm-[a-z]+/g))];
  expect(classes.length).toBeGreaterThan(3);
  for (const name of classes) expect(frame).toContain(`.${name}`);
});
