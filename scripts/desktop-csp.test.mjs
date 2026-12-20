// The desktop app's CSP and the agent-visual frame (decisions/0007, protocol.md §5.5a). A srcdoc
// frame inherits its page's policy (PLATFORM-032), so visuals load the shell's frame origin
// (apps/desktop/src-tauri/src/frame_host.rs), whose response sends the frame's own policy. The fix
// must never come from loosening the app's policy, and the two copies of the frame's policy (the
// shell's header, the web client's meta tag) must stay the same, byte for byte.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FRAME_CSP } from "../apps/web/src/visuals/frame.ts";
import { FRAME_DOCUMENT_KEY } from "../apps/web/src/visuals/host.ts";
import { repoRoot } from "./lib/proc.mjs";

const tauriDir = join(repoRoot, "apps", "desktop", "src-tauri");
const conf = (name) => JSON.parse(readFileSync(join(tauriDir, name), "utf8"));
const frameHost = readFileSync(join(tauriDir, "src", "frame_host.rs"), "utf8");

/** "a b; c d" → Map { a → [b], c → [d] } */
function directives(policy) {
  return new Map(
    policy
      .split(";")
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const [name, ...sources] = d.split(/\s+/);
        return [name.toLowerCase(), sources];
      }),
  );
}

/** Every `const NAME: &str = "...";` in frame_host.rs (one per cfg variant). */
const rustStrings = (name) =>
  [...frameHost.matchAll(new RegExp(`const ${name}: &str = "([^"]*)";`, "g"))].map((m) => m[1]);

describe("the desktop app's CSP", () => {
  const csp = directives(conf("tauri.conf.json").app.security.csp);

  it("never lets the page run inline or eval'd script", () => {
    const script = csp.get("script-src") ?? csp.get("default-src") ?? [];
    expect(script).toContain("'self'");
    for (const source of script) {
      expect(source).toMatch(/^'(self|sha(256|384|512)-[A-Za-z\d+/=]+|nonce-[^']+)'$/);
    }
    expect(csp.has("script-src-elem")).toBe(false);
    expect(csp.has("script-src-attr")).toBe(false);
  });

  it("frames only the shell's frame origin", () => {
    const [scheme] = rustStrings("SCHEME");
    const origins = rustStrings("ORIGIN");
    expect(origins).toEqual(
      expect.arrayContaining([`http://${scheme}.localhost`, `${scheme}://localhost`]),
    );
    // WebView2 serves the scheme as http://<scheme>.localhost; WKWebView as <scheme>://localhost.
    expect(csp.get("frame-src")).toEqual([`http://${scheme}.localhost`, `${scheme}:`]);
  });

  it("is set in tauri.conf.json only, so no platform or dev config replaces it", () => {
    const others = readdirSync(tauriDir).filter((f) => /^tauri\..+\.conf\.json$/.test(f));
    for (const name of others) expect(conf(name).app?.security, name).toBeUndefined();
  });
});

describe("the visual frame origin", () => {
  it("sends the frame's CSP, plus a scripts-only sandbox wherever the page loads", () => {
    expect(rustStrings("FRAME_CSP")).toEqual([FRAME_CSP]);
    expect(frameHost).toContain('format!("{FRAME_CSP}; sandbox allow-scripts")');
  });

  it("takes the document from the field the web client posts it in", () => {
    expect(frameHost).toContain(`d.${FRAME_DOCUMENT_KEY}`);
  });
});
