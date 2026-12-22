// The release scripts against a made-up app and a fake `gh`: what they refuse, and that only
// `--confirm` can write. Nothing here reaches GitHub or the real key.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSteps, UsageError } from "../lib/steps.mjs";
import { writeHalf } from "./half.mjs";
import { intent } from "./intent.mjs";
import { verifyFile } from "./minisign.mjs";
import { promote } from "./promote.mjs";
import { publish } from "./publish.mjs";

// Made by Tauri's own signer (`signer sign --app-version 9.9.9`) for a file holding CONTENT, with a
// throwaway key that no longer exists.
const CONTENT = "a signed update\n";
const PUBKEY =
  "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDQyRDYwMjJBMEMxRjgxNTUKUldSVmdSOE1LZ0xXUXJCWndNcm5GMkF5VGplYlhMSExTWGgxVjZaekJtQTgzeUYrcS90Ymlhd0sK";
const SIGNATURE =
  "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSVmdSOE1LZ0xXUWtkWDJaNWJ4OHN1YlNMaDlnYW81NnUySHh0ZXMzQlQ4eFpteGlNanUvVVlPbTl3ZzVmQ2NsL3JwWjZLRUlPODQwQnVpQ3BKYXdobVVyQ2p5NDJHQXd3PQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3ODg4OTA1CWZpbGU6YXBwLmJpbgl2ZXJzaW9uOjkuOS45CjVSOG5OYjZUaFlCNTR5VGNmamFuSXVoVFFVaFVDbXpjbzZCS2pIREt4V01zRUl4ZG1RZFc5ZkFYdG9kWmJERnE3cHdzbi96akpjNm5sMnV2QWFTeER3PT0K";
const OTHER_KEY = JSON.parse(
  readFileSync(
    new URL("../../apps/desktop/src-tauri/tauri.release.windows.conf.json", import.meta.url),
  ),
).plugins.updater.pubkey;

const app = {
  productName: "Example App",
  version: "9.9.9",
  repo: "example/app",
  platforms: {
    windows: { target: "windows-x86_64", pubkey: PUBKEY },
    macos: { target: "darwin-aarch64", pubkey: PUBKEY },
  },
};
const COMMIT = "c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00";
const url = (name) => `https://github.com/example/app/releases/download/v9.9.9/${name}`;

let root;
let steps;
let said;
const print = (line) => said.push(line);
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mythra-release-"));
  said = [];
  steps = createSteps({ logDir: join(root, "logs"), print });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function addHalf(platform, { commit = COMMIT, signature = SIGNATURE } = {}) {
  const dir = join(root, "9.9.9", platform);
  const updater = `ExampleApp_9.9.9_${platform}.bin`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, updater), CONTENT);
  writeFileSync(join(dir, `${updater}.sig`), signature);
  const files = [updater, `${updater}.sig`];
  await writeHalf(dir, { platform, version: "9.9.9", commit, updater, files });
  return join(dir, updater);
}

function notesFile() {
  const file = join(root, "notes.md");
  writeFileSync(file, "What's new.\n");
  return file;
}

/** GitHub with at most one release in it. Records every `gh` command. */
function fakeGitHub({ release, hasCommit = true, latest = "v1.0.0", received = (d) => d } = {}) {
  const calls = [];
  const state = { release, latest };
  const ok = (value) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
  const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
  const run = async (args) => {
    calls.push(args);
    const [command, action] = args;
    const path = args.at(-1);
    if (command === "release" && action === "create") {
      const files = args.slice(3, args.indexOf("--draft"));
      const assets = files.map((f) => ({
        name: basename(f),
        digest: received(`sha256:${sha(f)}`),
      }));
      state.release = { tag_name: args[2], draft: true, prerelease: true, assets };
      return ok("");
    }
    if (command === "release" && action === "edit") {
      if (args.includes("--draft=false")) state.release.draft = false;
      if (args.includes("--prerelease=false")) state.release.prerelease = false;
      if (args.includes("--latest")) state.latest = args[2];
      return ok("");
    }
    if (path.includes("/releases?")) return ok(state.release ? [state.release] : []);
    if (path.endsWith("/releases/latest")) return ok({ tag_name: state.latest });
    if (path.includes("/releases/assets/")) return ok(state.release.feed);
    if (path.includes("/commits/") && hasCommit) return ok({});
    return { code: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
  };
  const writes = () =>
    calls.filter((a) => !(a[0] === "api" && a[1] === "--method" && a[2] === "GET"));
  return { run, state, writes };
}

describe("the updater signature check", () => {
  it("accepts what Tauri's signer made and refuses anything else", async () => {
    const file = join(root, "app.bin");
    writeFileSync(file, CONTENT);
    await verifyFile(file, SIGNATURE, PUBKEY, "9.9.9");
    await expect(verifyFile(file, SIGNATURE, OTHER_KEY, "9.9.9")).rejects.toThrow("different key");
    await expect(verifyFile(file, SIGNATURE, PUBKEY, "9.9.8")).rejects.toThrow("version 9.9.9");
    const relabelled = Buffer.from(SIGNATURE, "base64").toString().replace("9.9.9", "9.9.8");
    await expect(
      verifyFile(file, Buffer.from(relabelled).toString("base64"), PUBKEY, "9.9.8"),
    ).rejects.toThrow("comment was changed");
    writeFileSync(file, `${CONTENT}!`);
    await expect(verifyFile(file, SIGNATURE, PUBKEY, "9.9.9")).rejects.toThrow("isn't the one");
  });
});

describe("release:publish and release:promote", () => {
  it("need a dry run, or the version they're for", () => {
    const parse = (...args) => intent("release:publish", "9.9.9", { args });
    expect(parse("--dry-run").confirmed).toBe(false);
    expect(parse("--confirm", "9.9.9").confirmed).toBe(true);
    for (const args of [[], ["--confirm", "9.9.8"], ["--dry-run", "--confirm", "9.9.9"], ["-y"]]) {
      expect(() => parse(...args), args.join(" ")).toThrow(UsageError);
    }
  });
});

describe("release:publish", () => {
  const go = (github, confirmed) =>
    publish({ app, root, notesFile: notesFile(), steps, confirmed, print, run: github.run });

  it("merges both halves into latest.json, and a dry run only reads from GitHub", async () => {
    await addHalf("windows");
    await addHalf("macos");
    const github = fakeGitHub();
    expect(await go(github, false), said.join("\n")).toBe(true);
    expect(github.writes()).toEqual([]);
    expect(said.at(-1)).toContain("Dry run: nothing was uploaded.");
    expect(JSON.parse(readFileSync(join(root, "9.9.9", "latest.json"), "utf8"))).toEqual({
      version: "9.9.9",
      notes: "What's new.",
      pub_date: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      platforms: {
        "windows-x86_64": { signature: SIGNATURE, url: url("ExampleApp_9.9.9_windows.bin") },
        "darwin-aarch64": { signature: SIGNATURE, url: url("ExampleApp_9.9.9_macos.bin") },
      },
    });
  });

  it("publishes a prerelease that isn't the latest, once GitHub has every file whole", async () => {
    await addHalf("windows");
    await addHalf("macos");
    const github = fakeGitHub();
    expect(await go(github, true), said.join("\n")).toBe(true);
    expect(github.writes().map((args) => args[1])).toEqual(["create", "edit"]);
    expect(github.state).toMatchObject({
      latest: "v1.0.0",
      release: { draft: false, prerelease: true },
    });
    expect(github.state.release.assets.map((asset) => asset.name)).toContain("latest.json");
  });

  it("leaves a damaged upload as a draft", async () => {
    await addHalf("windows");
    await addHalf("macos");
    const github = fakeGitHub({ received: () => "sha256:0" });
    await expect(go(github, true)).rejects.toThrow("didn't arrive whole");
    expect(github.state.release.draft).toBe(true);
  });

  const published = { tag_name: "v9.9.9", draft: false, prerelease: true, assets: [] };
  it.each([
    ["a missing half", () => addHalf("windows"), {}, "macos half: not built"],
    [
      "a file that isn't the one that was built",
      async () => {
        await addHalf("windows");
        writeFileSync(await addHalf("macos"), "something else");
      },
      {},
      "was changed",
    ],
    [
      "halves from different commits",
      async () => {
        await addHalf("windows");
        await addHalf("macos", { commit: COMMIT.replaceAll("0", "1") });
      },
      {},
      "different commits",
    ],
    ["a published version", null, { release: published }, "already published"],
    ["an unfinished draft", null, { release: { ...published, draft: true } }, "a draft of v9.9.9"],
    ["a commit GitHub doesn't have", null, { hasCommit: false }, "isn't on GitHub"],
  ])("uploads nothing with %s, even when confirmed", async (_, arrange, online, why) => {
    if (arrange) await arrange();
    else await Promise.all([addHalf("windows"), addHalf("macos")]);
    const github = fakeGitHub(online);
    expect(await go(github, true)).toBe(false);
    expect(said.join("\n")).toContain(why);
    expect(github.writes()).toEqual([]);
  });
});

describe("release:promote", () => {
  const names = ["ExampleApp_9.9.9_windows.bin", "ExampleApp_9.9.9_macos.bin", "latest.json"];
  const assets = names.map((name, id) => ({
    id,
    name,
    state: "uploaded",
    browser_download_url: url(name),
  }));
  const feed = {
    version: "9.9.9",
    platforms: {
      "windows-x86_64": { signature: SIGNATURE, url: url(names[0]) },
      "darwin-aarch64": { signature: SIGNATURE, url: url(names[1]) },
    },
  };
  const prerelease = { tag_name: "v9.9.9", draft: false, prerelease: true, assets, feed };
  const go = (github, confirmed, version = "9.9.9") =>
    promote({ app: { ...app, version }, steps, confirmed, print, run: github.run });

  it("makes the prerelease the latest release, but only when confirmed", async () => {
    const github = fakeGitHub({ release: { ...prerelease } });
    expect(await go(github, false), said.join("\n")).toBe(true);
    expect(github.writes()).toEqual([]);
    expect(await go(github, true)).toBe(true);
    expect(github.writes()).toHaveLength(1);
    expect(github.state).toMatchObject({ latest: "v9.9.9", release: { prerelease: false } });
  });

  const oneFile = { ...feed, platforms: { "windows-x86_64": feed.platforms["windows-x86_64"] } };
  it.each([
    ["an unpublished version", {}, "9.9.9", "isn't published yet"],
    ["a test version", {}, "9.9.9-alpha.1", "is a test version"],
    ["a feed without the Mac", { release: { ...prerelease, feed: oneFile } }, "9.9.9", "darwin"],
    [
      "a feed whose file never arrived",
      { release: { ...prerelease, assets: assets.slice(1) } },
      "9.9.9",
      "windows-x86_64: https://github.com/example/app/releases/download/v9.9.9/",
    ],
  ])("changes nothing for %s, even when confirmed", async (_, online, version, why) => {
    const github = fakeGitHub(online);
    expect(await go(github, true, version)).toBe(false);
    expect(said.join("\n")).toContain(why);
    expect(github.writes()).toEqual([]);
  });
});
