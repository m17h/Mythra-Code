// PLAN.md section 4: 2.0 updates 1.x in place only if these values never change. They are written out
// here on purpose, so a change to a config file can't pass by changing the test's source with it.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { flavorConf, readConf } from "../apps/desktop/scripts/desktop.mjs";
import { repoRoot } from "./lib/proc.mjs";
import { readSignature } from "./release/minisign.mjs";
import { macUpdaterKey, windowsUpdaterKey } from "./release/sign.mjs";

const IDENTIFIER = "com.kiwi.harness";
const FEED = "https://github.com/m17h/Mythra-Code/releases/latest/download/latest.json";
const PUBKEYS = {
  windows:
    "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEZCQkJFRjhDNjQzNTRFNEQKUldSTlRqVmtqTys3K3lMbkdUbkM4WWgxUCtENHJMbFdRaHRMYTdaTm9oemp4T1dyQkxRZGx0WjAK",
  macos:
    "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEREMjg0NDc1QTlCN0Q0OEYKUldTUDFMZXBkVVFvM1NHa21BajdjbXN5ZStISEhIeWlEbW00NDN2VHZCWmZjc3FpTmNwWG81UHQK",
};
// From 1.37.3's public latest.json: the signatures its installs accepted.
const PUBLISHED = {
  windows:
    "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVSTlRqVmtqTys3K3k0ZFcrclVVWmlXbkkrSGRRbEZuOHJZRXFBeGp3QWZ5c2s3RW9NQWxtazlBWWYvSzBnNGZYWjczWFlxSG81M0hOaW9ybkZZQ0QrUUdOTWlTQnpnMGdzPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3NjI0MDU0CWZpbGU6TXl0aHJhIENvZGVfMS4zNy4zX3g2NC1zZXR1cC5leGUKbzlMRTdNNFNIcEV2MnExRXQzWkU0QjJkTVJpRGdWSHlBY2g1S3NoeDdCZEhmNUl0VTFlREVmZ0FCZjJ3ZjRuR3VGVnRmVFhwc0lhSnM4UWUzNVRqRGc9PQo=",
  macos:
    "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVTUDFMZXBkVVFvM2JGVDJRTFdHOVRKOWJONkNoQnV6UmpCWUhTZlZZRXJHVE4xVzFCRTNNTExXOVBUSzNIa2I5SThXdkhrQWMwd3ZvQm5GTTJ6Mzd2MFh5cHRZN045VFFzPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk3NjIzNjE1CWZpbGU6TXl0aHJhIENvZGUuYXBwLnRhci5negpBaDFDNU94SzBZbGgyZ3lQTENHQWwyejBIanZDcFUyWVlud3lBT3QvMnpvaXVweUI0WlFrbHlxYmFxMkRPbDJEU1E1M3RiUjdOWW1tTkloV29rUUdBZz09Cg==",
};

const release = (platform) =>
  readConf(["tauri.release.conf.json", `tauri.release.${platform}.conf.json`]);

describe("the release build", () => {
  it.each(["windows", "macos"])("keeps 1.x's identity, feed and key on %s", (platform) => {
    const conf = release(platform);
    expect(conf.identifier).toBe(IDENTIFIER);
    expect(conf.productName).toBe("Mythra Code");
    expect(conf.mainBinaryName).toBe("mythra-code");
    expect(conf.plugins.updater.endpoints).toEqual([FEED]);
    expect(conf.plugins.updater.pubkey).toBe(PUBKEYS[platform]);
    // The key that signed 1.x is the only one its installs trust.
    expect(() => readSignature(PUBLISHED[platform], PUBKEYS[platform])).not.toThrow();
  });

  it("installs where 1.x is installed, and is found where 1.x was", () => {
    const { bundle } = release("windows");
    expect(bundle.windows.nsis.installMode).toBe("currentUser");
    // NSIS keeps the install folder in HKCU\Software\<publisher>\<product>. Unset, the publisher is
    // the identifier's second part, "kiwi", as in 1.x.
    expect(bundle.publisher).toBeUndefined();
  });

  it("refuses an update whose signature is for another version", () => {
    expect(release("windows").plugins.updater.requireSignedVersion).toBe(true);
  });

  it("is signed on the PC with the key 1.x was signed with", () => {
    expect(windowsUpdaterKey()).toEqual({
      path: join(homedir(), ".tauri", "openkiwi-windows-updater.key"),
      passwordFile: join(homedir(), ".tauri", "openkiwi-windows-updater-password.xml"),
    });
  });

  it("is signed on the Mac with the key 1.x was signed with", () => {
    expect(macUpdaterKey()).toEqual({
      path: join(homedir(), ".tauri", "openkiwi-updater.key"),
      keychainItem: "com.openkiwi.updater-signing",
    });
  });
});

describe("every other build", () => {
  it("has a name, a binary and an identifier of its own", () => {
    for (const key of ["productName", "mainBinaryName", "identifier"]) {
      const values = ["dev", "beta", "release", "staging"].map((f) => flavorConf(f)[key]);
      expect(new Set(values).size, `${key}: ${values}`).toBe(4);
    }
  });

  it("has no update feed, and staging has nothing of the real one", () => {
    for (const flavor of ["dev", "beta", "staging"]) {
      expect(flavorConf(flavor).plugins?.updater, flavor).toBeUndefined();
    }
    for (const file of ["kit.mjs", "legacy.mjs", "drill.mjs", "feed.mjs"]) {
      const source = readFileSync(join(repoRoot, "scripts", "staging", file), "utf8");
      expect(source, file).not.toContain("github.com");
      for (const pubkey of Object.values(PUBKEYS)) expect(source, file).not.toContain(pubkey);
    }
  });
});
