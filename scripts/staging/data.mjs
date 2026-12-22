// What the staging app keeps on this PC, and what a 1.x under the same identity would. 2.0 has 1.x's
// identifier, so an uninstaller that goes by it deletes 1.x's data (PLATFORM-043), and a window that does
// writes into 1.x's files (PLATFORM-044): the drill checks where 2.0's window has its own, and what each
// uninstall keeps and deletes. The staged 1.37.3 has its data elsewhere (QA mode), so stand-ins go where
// a real 1.x keeps it. Its window's files are in the real place.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { enginePaths } from "../../apps/engine/src/bootstrap/paths.ts";
import { KEY_ACCOUNTS, keychainEntry } from "../../apps/engine/src/testing/keychain.ts";
import { IDENTITY, workDir } from "./kit.mjs";
import { filesIn } from "./others.mjs";

const { productName, identifier } = IDENTITY;
export const local = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
export const roaming = process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
export const dataRoot = join(homedir(), ".mythra", "code-staging");

/** The files of 2.0's window (`window_files` in the shell's paths.rs). */
export const ownWindow = `${dataRoot}-window`;

/** The data root and every folder 2.0 keeps beside it. */
const FOLDERS = [
  ...Object.values(enginePaths(dataRoot)).filter((path) => dirname(path) === dirname(dataRoot)),
  ownWindow,
];

/** 1.x's two folders. The files of its window are in the second one, where 1.37.3 makes them itself. */
const [legacyData, legacyWindow] = [join(roaming, identifier), join(local, identifier)];
const LEGACY_FILES = [
  join(legacyData, "openkiwi.sqlite3"),
  join(legacyData, "codex-home", "auth.json"),
  join(legacyData, "normal-chats", "one", "notes.md"),
  join(legacyWindow, "theme-preview-webview", "Local State"),
];
const LEGACY_KEY = "openai-api-key";
const legacyFiles = () => new Set([legacyData, legacyWindow].flatMap(filesIn));
/** Every file in them as 1.x left it. */
let leftBy1x;

/** A folder of the user's own that an added account links to, as 2.0 makes it for their skills. */
const linked = join(workDir, "linked", "skills");

const key = (account) => keychainEntry(identifier, account);

/** Puts 1.x's data where a real 1.x has it. */
export async function addLegacyData() {
  for (const file of LEGACY_FILES) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `1.x's ${file}\n`);
  }
  await key(LEGACY_KEY).write("1.x");
}

/**
 * Whether 1.x's window is gone and 2.0's is open, on files of its own. WebView2 keeps a `lockfile` in a
 * folder for as long as a window uses it. From here on nothing in 1.x's folders may change (`lost`).
 */
export function windowsApart() {
  const inUse = (folder) => existsSync(join(folder, "EBWebView", "lockfile"));
  if (inUse(legacyWindow) || !inUse(ownWindow)) return false;
  leftBy1x = legacyFiles();
  return true;
}

/** What's gone, new or different: 1.x's data, or what an account links to. */
export async function lost() {
  const same = (file) => existsSync(file) && readFileSync(file, "utf8") === `1.x's ${file}\n`;
  const gone = LEGACY_FILES.filter((file) => !same(file));
  gone.push(...leftBy1x.symmetricDifference(legacyFiles()));
  if (!existsSync(join(linked, "SKILL.md"))) gone.push(linked);
  if ((await key(LEGACY_KEY).read()) !== "1.x") gone.push(`the key ${LEGACY_KEY}`);
  return gone;
}

/** Something in every place 2.0 keeps data in, also those this drill has no other use for. */
export async function addOwnData() {
  for (const folder of FOLDERS) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "drill.txt"), "2.0's\n");
  }
  mkdirSync(linked, { recursive: true });
  writeFileSync(join(linked, "SKILL.md"), "The user's own.\n");
  const account = join(enginePaths(dataRoot).accounts, "claude", "drill");
  mkdirSync(account, { recursive: true });
  symlinkSync(linked, join(account, "skills"), "junction");
  for (const name of KEY_ACCOUNTS) await key(name).write("2.0");
}

/** Where 2.0 has data now: its folders and keys. */
export async function ownData() {
  const found = FOLDERS.filter(existsSync);
  for (const name of KEY_ACCOUNTS) if (await key(name).read()) found.push(`the key ${name}`);
  return found;
}

/** How many places `ownData` has when it's all there. */
export const ALL_OWN_DATA = FOLDERS.length + KEY_ACCOUNTS.length;

/** Everything the staging app and the stand-ins have outside the program folder, except keys. */
export function leftovers() {
  const inFolder = (dir, prefix) =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((name) => name.startsWith(prefix))
          .map((name) => join(dir, name))
      : [];
  return [
    ...inFolder(dirname(dataRoot), "code-staging"),
    ...inFolder(local, identifier),
    ...inFolder(roaming, identifier),
    ...inFolder(tmpdir(), `${productName}-`),
  ];
}

export async function removeKeys() {
  for (const name of [...KEY_ACCOUNTS, LEGACY_KEY]) await key(name).remove();
}
