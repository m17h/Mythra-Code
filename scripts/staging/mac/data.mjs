// What the staging app keeps on a Mac, and what a 1.x under the same identity would: what data.mjs is
// on Windows. 2.0 has 1.x's identifier, and macOS sorts a window's files by it, so 2.0's window has a
// named store of its own beside 1.x's (chrome.rs, PLATFORM-044). There's no uninstaller: removing the app
// leaves all of it.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { keychainEntry } from "../../../apps/engine/src/testing/keychain.ts";
import { dataRoot } from "../data.mjs";
import { IDENTITY } from "../kit.mjs";
import { filesIn } from "../others.mjs";

const { identifier } = IDENTITY;
const library = join(homedir(), "Library");

/** 1.x's data, and the files of its window, which 1.37.3 makes itself. */
const legacyData = join(library, "Application Support", identifier);
const legacyWindow = join(library, "WebKit", identifier, "WebsiteData");
const LEGACY_FILES = [
  join(legacyData, "openkiwi.sqlite3"),
  join(legacyData, "codex-home", "auth.json"),
  join(legacyData, "normal-chats", "one", "notes.md"),
];
const legacyKey = () => keychainEntry(identifier, "openai-api-key");
const legacyFiles = () => new Set([legacyData, legacyWindow].flatMap(filesIn));
/** Every file in them as 1.x left it. */
let leftBy1x;

/** The files of 2.0's window: WebKit names the folder after the store, `mythra-code-2.0w` in bytes. */
export const ownWindow = join(
  library,
  "WebKit",
  identifier,
  "WebsiteDataStore",
  "6D797468-7261-2D63-6F64-652D322E3077",
);

/** Puts 1.x's data where a real 1.x has it. */
export async function addLegacyData() {
  for (const file of LEGACY_FILES) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `1.x's ${file}\n`);
  }
  await legacyKey().write("1.x");
}

/** Whether 2.0's window has its own files. From here on nothing of 1.x's may change (`lost`). */
export function windowsApart() {
  if (filesIn(legacyWindow).length === 0)
    throw new Error(`1.x's window left nothing in ${legacyWindow}`);
  if (filesIn(ownWindow).length === 0) return false;
  leftBy1x = legacyFiles();
  return true;
}

/** What's gone, new or different of 1.x's data. */
export async function lost() {
  const same = (file) => existsSync(file) && readFileSync(file, "utf8") === `1.x's ${file}\n`;
  const gone = LEGACY_FILES.filter((file) => !same(file));
  gone.push(...leftBy1x.symmetricDifference(legacyFiles()));
  if ((await legacyKey().read()) !== "1.x") gone.push("the key openai-api-key");
  return gone;
}

/** The folders macOS and the app make for this identity. */
export function leftovers() {
  const inFolder = (dir, prefix) =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((name) => name.startsWith(prefix))
          .map((name) => join(dir, name))
      : [];
  const places = ["Application Support", "Caches", "HTTPStorages", "Logs", "Preferences"];
  return [
    ...inFolder(dirname(dataRoot), "code-staging"),
    ...[...places, "Saved Application State", "WebKit"].flatMap((place) =>
      inFolder(join(library, place), identifier),
    ),
  ];
}

export const removeKey = () => legacyKey().remove();
