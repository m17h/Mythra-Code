// Small read-only file helpers. Nothing in this package writes to Relay's files or skill folders.
import type { Stats } from "node:fs";
import { lstat, open, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

export async function tryLstat(p: string): Promise<Stats | null> {
  try {
    return await lstat(p);
  } catch {
    return null;
  }
}

export async function tryStat(p: string): Promise<Stats | null> {
  try {
    return await stat(p);
  } catch {
    return null;
  }
}

/** The real path, following links and junctions; null when missing or dangling. */
export async function tryRealpath(p: string): Promise<string | null> {
  try {
    return await realpath(p);
  } catch {
    return null;
  }
}

export async function isFile(p: string): Promise<boolean> {
  return (await tryStat(p))?.isFile() ?? false;
}

export async function isDir(p: string): Promise<boolean> {
  return (await tryStat(p))?.isDirectory() ?? false;
}

export type JsonRead =
  | { status: "missing" }
  | { status: "unreadable"; error: string }
  | { status: "ok"; value: unknown };

export async function readJson(p: string): Promise<JsonRead> {
  let text: string;
  try {
    text = await readFile(p, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing" };
    return { status: "unreadable", error: String(e) };
  }
  try {
    return { status: "ok", value: JSON.parse(text.replace(/^﻿/, "")) };
  } catch (e) {
    return { status: "unreadable", error: String(e) };
  }
}

/** Reads at most `cap` bytes. `bytes` is the file's full size. */
export async function readCapped(
  p: string,
  cap: number,
): Promise<{ text: string; bytes: number; truncated: boolean } | null> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(p, "r");
    const bytes = (await handle.stat()).size;
    const len = Math.min(bytes, cap);
    const buf = Buffer.alloc(len);
    await handle.read(buf, 0, len, 0);
    return { text: buf.toString("utf8"), bytes, truncated: bytes > cap };
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

// Unresolved paths compare case-insensitively on Windows; real paths come back in on-disk case.
function norm(p: string): string {
  const r = resolve(p);
  return process.platform === "win32" ? r.toLowerCase() : r;
}

export function samePath(a: string, b: string): boolean {
  return norm(a) === norm(b);
}

/** `child` is `parent` or inside it. */
export function isWithin(child: string, parent: string): boolean {
  const rel = relative(norm(parent), norm(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** `~`, `~/x` and `~\x` expand to the home folder; anything else is taken as given. */
export function expandTilde(s: string, home: string): string {
  const t = s.trim();
  if (t === "~") return home;
  if (t.startsWith("~/") || t.startsWith("~\\")) return join(home, t.slice(2));
  return t;
}

export function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

export function asString(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}
