// What the staging app keeps on this PC, and what a 1.x under the same identity would. 2.0 has 1.x's
// identifier, so an uninstaller that goes by it deletes 1.x's data (PLATFORM-043): the drill checks what
// each uninstall keeps and what it deletes. The staged 1.37.3 has its data elsewhere (QA mode), so
// stand-ins go where a real 1.x keeps it.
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

const { productName, identifier } = IDENTITY;
export const local = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
export const roaming = process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
export const dataRoot = join(homedir(), ".mythra", "code-staging");

/** The data root and every folder 2.0 keeps beside it. */
const FOLDERS = Object.values(enginePaths(dataRoot)).filter(
  (path) => dirname(path) === dirname(dataRoot),
);

const LEGACY_FILES = [
  join(roaming, identifier, "openkiwi.sqlite3"),
  join(roaming, identifier, "codex-home", "auth.json"),
  join(roaming, identifier, "normal-chats", "one", "notes.md"),
  join(local, identifier, "theme-preview-webview", "Local State"),
];
const LEGACY_KEY = "openai-api-key";
/** The windows' own files, one folder for both versions. 1.37.3 makes it here too. */
const windowFiles = join(local, identifier, "EBWebView");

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

/** What's gone or different: 1.x's data, or what an account links to. */
export async function lost() {
  const same = (file) => existsSync(file) && readFileSync(file, "utf8") === `1.x's ${file}\n`;
  const gone = LEGACY_FILES.filter((file) => !same(file));
  if (!existsSync(windowFiles)) gone.push(windowFiles);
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
