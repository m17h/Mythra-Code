// The first commit of a test's repository, as `git add` and `git commit` leave it, written without starting
// either: most tests begin with one, and what they test comes after it. Git reads the result like any
// other repository. What needs Git's own judgement (attributes, ignored files, links) is left to it.
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

const WINDOWS = process.platform === "win32";
/** Files that change what a commit holds. */
const RULES = new Set([".git", ".gitattributes", ".gitignore", ".gitmodules"]);
/** Settings that do, in the repository's config. */
const SETTINGS = /autocrlf = (?!false)|\beol\b|safecrlf|objectformat|excludesfile|attributesfile/i;

interface File {
  path: Buffer;
  id: Buffer;
  executable: boolean;
  stat: ReturnType<typeof statOf>;
}

const statOf = (file: string) => lstatSync(file, { bigint: true });

/** Commits every file in `dir`, or answers null, with nothing done, when Git has to. */
export function writeFirstCommit(dir: string, who: string, message: string): string | null {
  const gitDir = join(dir, ".git");
  if (existsSync(join(gitDir, "index")) || existsSync(join(gitDir, "refs", "heads", "main"))) {
    return null;
  }
  if (readFileSync(join(gitDir, "HEAD"), "utf8").trim() !== "ref: refs/heads/main") return null;
  if (existsSync(join(gitDir, "info", "exclude"))) return null;
  if (SETTINGS.test(readFileSync(join(gitDir, "config"), "utf8"))) return null;
  const found = readdirSync(dir, { recursive: true, withFileTypes: true }).flatMap((e) => {
    const file = join(e.parentPath, e.name);
    return file === gitDir || file.startsWith(join(gitDir, "/")) ? [] : [{ e, file }];
  });
  if (found.some(({ e }) => RULES.has(e.name) || !(e.isFile() || e.isDirectory()))) return null;
  const files = found.filter(({ e }) => e.isFile());
  if (files.length === 0) return null;

  const store = (type: string, body: Buffer): Buffer => {
    const object = Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]);
    const id = createHash("sha1").update(object).digest();
    const hex = id.toString("hex");
    const folder = join(gitDir, "objects", hex.slice(0, 2));
    mkdirSync(folder, { recursive: true });
    const at = join(folder, hex.slice(2));
    if (!existsSync(at)) writeFileSync(at, deflateSync(object, { level: 1 }), { mode: 0o444 });
    return id;
  };
  const all = files
    .map(({ file }): File => {
      const stat = statOf(file);
      return {
        path: Buffer.from(file.slice(dir.length + 1).replaceAll("\\", "/")),
        id: store("blob", readFileSync(file)),
        executable: !WINDOWS && (Number(stat.mode) & 0o100) !== 0,
        stat,
      };
    })
    .sort((a, b) => Buffer.compare(a.path, b.path));

  /** For the index: each folder's name, files, folders and tree, a folder before what's in it. */
  const notes: Buffer[] = [];
  const tree = (name: Buffer, from: number, to: number, skip: number): Buffer => {
    const place = notes.push(Buffer.alloc(0)) - 1;
    const parts: Buffer[] = [];
    let folders = 0;
    for (let i = from; i < to; ) {
      const f = all[i] as File;
      const slash = f.path.indexOf("/", skip);
      let mode = f.executable ? "100755" : "100644";
      let id = f.id;
      let end = i + 1;
      if (slash >= 0) {
        const inside = f.path.subarray(0, slash + 1);
        while (end < to && all[end]?.path.subarray(0, slash + 1).equals(inside)) end++;
        mode = "40000";
        id = tree(f.path.subarray(skip, slash), i, end, slash + 1);
        folders++;
      }
      const own = f.path.subarray(skip, slash < 0 ? undefined : slash);
      parts.push(Buffer.from(`${mode} `), own, Buffer.alloc(1), id);
      i = end;
    }
    const id = store("tree", Buffer.concat(parts));
    notes[place] = Buffer.concat([name, Buffer.from(`\0${to - from} ${folders}\n`), id]);
    return id;
  };
  const root = tree(Buffer.alloc(0), 0, all.length, 0).toString("hex");

  const by = `${who} ${Math.floor(Date.now() / 1000)} +0000`;
  const text = `tree ${root}\nauthor ${by}\ncommitter ${by}\n\n${message}\n`;
  const commit = store("commit", Buffer.from(text)).toString("hex");
  writeFileSync(join(gitDir, "index"), indexOf(all, Buffer.concat(notes)));
  writeFileSync(join(gitDir, "COMMIT_EDITMSG"), `${message}\n`);
  mkdirSync(join(gitDir, "logs", "refs", "heads"), { recursive: true });
  const log = `${"0".repeat(40)} ${commit} ${by}\tcommit (initial): ${message}\n`;
  for (const ref of ["HEAD", "refs/heads/main"]) appendFileSync(join(gitDir, "logs", ref), log);
  writeFileSync(join(gitDir, "refs", "heads", "main"), `${commit}\n`);
  return commit;
}

/** An index (version 2) of these files as they are on disk now, with the note of its trees. */
function indexOf(files: readonly File[], notes: Buffer): Buffer {
  const numbers = (...all: number[]) => {
    const b = Buffer.alloc(all.length * 4);
    all.forEach((n, i) => {
      b.writeUInt32BE(n >>> 0, i * 4);
    });
    return b;
  };
  const time = (ns: bigint) => [Number(ns / 1_000_000_000n), Number(ns % 1_000_000_000n)] as const;
  const entries = files.map(({ path, id, executable, stat: s }) => {
    const mode = executable ? 0o100755 : 0o100644;
    // Git for Windows takes the time a file was made for the first, and has no numbers for the rest.
    const [made, dev, ino, uid, gid] = WINDOWS
      ? [s.birthtimeNs, 0, 0, 0, 0]
      : [s.ctimeNs, Number(s.dev), Number(s.ino & 0xffffffffn), Number(s.uid), Number(s.gid)];
    const head = numbers(
      ...time(made),
      ...time(s.mtimeNs),
      dev,
      ino,
      mode,
      uid,
      gid,
      Number(s.size),
    );
    const flags = Buffer.alloc(2);
    flags.writeUInt16BE(Math.min(path.length, 0xfff));
    const size = 62 + path.length;
    return Buffer.concat([head, id, flags, path, Buffer.alloc(8 - (size % 8))]);
  });
  const body = Buffer.concat([
    Buffer.from("DIRC"),
    numbers(2, files.length),
    ...entries,
    Buffer.from("TREE"),
    numbers(notes.length),
    notes,
  ]);
  return Buffer.concat([body, createHash("sha1").update(body).digest()]);
}
