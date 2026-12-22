// Recording one scenario: everything each `codex app-server` it starts reads and writes, from the
// handshake on, into one fixture. The recorder scrubs secrets, addresses and the home folder before
// a frame touches the disk; `tidy` then takes out what else says whose machine it was and keeps the
// frames linked up. A scenario that restarts Codex holds both processes, each from its `initialize`.
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createFileRecorder,
  type FixtureHeader,
  type FrameRecorder,
  frameData,
  type ProcessLauncher,
  type ProviderProcess,
  scrubSecrets,
} from "@mythra/provider-kit";

export const FIXTURES = fileURLToPath(new URL("../../fixtures/codex/", import.meta.url));

export interface RecordingOptions {
  scenario: string;
  /** Where the raw frames go until they're saved. */
  dir: string;
  launcher: ProcessLauncher;
  codexVersion: string;
  /** Folders the scenario works in, and the name each has in the fixture. */
  folders: Readonly<Record<string, string>>;
  /** More about the recording, for the fixture's first line. */
  header?: Readonly<Record<string, unknown>>;
  /** The Codex home is a throwaway one. What's set up in the user's own is never recorded. */
  throwaway?: boolean;
  /** Also what Codex logs, which can name the user's own setup: throwaway homes only. */
  stderr?: boolean;
}

export class Recording {
  /** Starts processes, and records every app-server among them. */
  readonly launcher: ProcessLauncher;
  /** The app-server started last, for a scenario that kills it. */
  server: ProviderProcess | null = null;
  readonly #o: RecordingOptions;
  readonly #recorder: FrameRecorder;

  constructor(o: RecordingOptions) {
    this.#o = o;
    this.#recorder = createFileRecorder({
      path: join(o.dir, `${o.scenario}.raw.jsonl`),
      provider: "codex",
      scenario: o.scenario,
      versions: { codex: o.codexVersion },
      scrub: { homeDir: homedir() },
    });
    this.launcher = {
      contained: o.launcher.contained,
      spawn: (spec) => {
        if (!spec.args.includes("app-server")) return o.launcher.spawn(spec);
        const onStderr = (text: string) => {
          if (o.stderr) this.#recorder.record("err", text);
          spec.onStderr?.(text);
        };
        this.server = this.#tap(o.launcher.spawn({ ...spec, onStderr }));
        return this.server;
      },
    };
  }

  /** Writes the fixture, `more` on its first line, and returns how many frames it holds. */
  async save(more: Readonly<Record<string, unknown>> = {}): Promise<number> {
    await this.#recorder.close();
    const raw = readFileSync(this.#recorder.path, "utf8");
    const text = tidy(raw, this.#o.folders, { ...this.#o.header, ...more });
    writeFileSync(join(FIXTURES, `${this.#o.scenario}.jsonl`), text);
    return text.trimEnd().split("\n").length - 1;
  }

  #tap(proc: ProviderProcess): ProviderProcess {
    const recorder = this.#recorder;
    const { asked, answered } = this.#o.throwaway ? EVERYTHING : withoutSetup();
    async function* lines() {
      for await (const line of proc.lines) {
        recorder.record("out", answered(frameData(line)));
        yield line;
      }
    }
    return {
      ...proc,
      lines: lines(),
      write(text, options) {
        recorder.record("in", asked(frameData(text)));
        return proc.write(text, options);
      },
    };
  }
}

/** What Codex says is set up in a home, as an empty one would answer. */
const SETUP: Readonly<Record<string, unknown>> = {
  "config/read": { config: {} },
  "plugin/installed": { marketplaces: [], marketplaceLoadErrors: [] },
};

interface Filter {
  /** A frame to Codex, and one from it, as they may be recorded. */
  asked(data: unknown): unknown;
  answered(data: unknown): unknown;
}
const EVERYTHING: Filter = { asked: (data) => data, answered: (data) => data };

/**
 * Takes the user's own setup out of the frames before they reach the disk: what Codex says it is,
 * with the env their MCP servers get, and the servers, plugins and apps a thread at Ask first names.
 */
function withoutSetup(): Filter {
  const waiting = new Map<unknown, unknown>();
  return {
    asked(data) {
      const f = data as Frame;
      if (f.method && f.method in SETUP) waiting.set(f.id, SETUP[f.method]);
      const config = f.params?.config as Record<string, unknown> | undefined;
      if (!config) return data;
      const kept = Object.entries(config).map(([k, v]) => [k, NAMED.has(k) ? unnamed(v) : v]);
      return { ...f, params: { ...f.params, config: Object.fromEntries(kept) } };
    },
    answered(data) {
      const { id, method } = data as Frame;
      if (method || !waiting.has(id)) return data;
      const result = waiting.get(id);
      waiting.delete(id);
      return { id, result };
    },
  };
}

const NAMED = new Set(["mcp_servers", "plugins", "apps"]);
/** Only Codex's defaults, and Mythra's own server: the one with an address. */
const unnamed = (table: unknown) =>
  Object.fromEntries(
    Object.entries(table as Record<string, object>).filter(
      ([name, entry]) => name === "_default" || "url" in entry,
    ),
  );

/** Fields that name the user, their machine or how much of their plan is used. */
const OWN: Readonly<Record<string, string | number>> = {
  accountId: "acct-1",
  chatgptAccountId: "acct-1",
  userId: "user-1",
  workspaceName: "workspace",
  balance: "0",
  usedPercent: 25,
};

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
const ITEM_ID = /\b(msg|rs|fc|ctc|ws|resp|call)_[0-9A-Za-z]{12,}\b/g;
/** What the adapter reads of a model; other fields say what the user's account may use. */
const MODEL_FIELDS = new Set([
  "id",
  "displayName",
  "hidden",
  "isDefault",
  "supportedReasoningEfforts",
  "inputModalities",
]);
/** A saved session's file name starts with the local time, which gives away the time zone. */
const ROLLOUT_TIME = /\brollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-/g;

/**
 * A recording as it's committed: the folders get plain names, ids become numbers of the same shape
 * (equal ids stay equal), the user's MCP servers lose their names, a model keeps only what the
 * adapter reads, and OpenAI's moderation report, which it ignores, is emptied.
 */
export function tidy(
  raw: string,
  folders: Readonly<Record<string, string>>,
  header: Readonly<Record<string, unknown>> = {},
): string {
  const [first, ...rest] = raw.trimEnd().split("\n");
  const rename = folderRules(folders);
  const ids = new Map<string, string>();
  const servers = new Map<string, string>();
  const numbered = (id: string, make: (n: number) => string) => {
    const key = id.toLowerCase();
    if (!ids.has(key)) ids.set(key, make(ids.size + 1));
    return ids.get(key) as string;
  };
  const text = (s: string) => {
    let out = s;
    for (const { from, to } of rename) out = out.replace(from, () => to);
    out = out.replace(ROLLOUT_TIME, "rollout-");
    out = out.replace(UUID, (id) =>
      numbered(id, (n) => `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`),
    );
    return out.replace(ITEM_ID, (id, kind: string) => numbered(id, (n) => `${kind}_${n}`));
  };
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return text(v);
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== "object") return v;
    return Object.fromEntries(
      Object.entries(v).map(([k, inner]) => {
        const own = OWN[k];
        // Codex names the folders it trusts in keys.
        return [text(k), own !== undefined && typeof inner === typeof own ? own : walk(inner)];
      }),
    );
  };
  const frame = (line: string) => {
    const f = JSON.parse(line) as { data: Frame };
    const { method, params, result } = f.data;
    if (Array.isArray(result?.data)) result.data = result.data.map(model);
    if (params && method === "turn/moderationMetadata") params.metadata = {};
    // The machine's name here; an MCP server's in a question about its tool.
    if (params && method === "remoteControl/status/changed") params.serverName = "this-pc";
    if (params && method === "mcpServer/startupStatus/updated") {
      const name = String(params.name);
      if (!servers.has(name)) servers.set(name, `mcp-${servers.size + 1}`);
      params.name = servers.get(name);
    }
    return JSON.stringify(walk(f));
  };
  const head = { ...(JSON.parse(first ?? "{}") as FixtureHeader), ...header };
  return `${[JSON.stringify(head), ...rest.map(frame)].join("\n")}\n`;
}

interface Frame {
  id?: unknown;
  method?: string;
  params?: Record<string, unknown>;
  result?: { data?: unknown };
}

/** An entry of a `model/list` reply, cut down; any other entry as it is. */
function model(entry: unknown): unknown {
  if (!entry || typeof entry !== "object" || !("supportedReasoningEfforts" in entry)) return entry;
  return Object.fromEntries(Object.entries(entry).filter(([k]) => MODEL_FIELDS.has(k)));
}

/**
 * Each folder in the forms it can take in a frame, longest first. The recorder already ran: it
 * shortens the home folder, but not in keys.
 */
function folderRules(folders: Readonly<Record<string, string>>): { from: RegExp; to: string }[] {
  const forms: ((p: string) => string)[] = [
    (p) => p.replaceAll("\\", "\\\\"),
    (p) => p,
    (p) => p.replaceAll("\\", "/"),
  ];
  return Object.entries(folders)
    .flatMap(([from, to]) => {
      const scrubbed = scrubSecrets(from, { homeDir: homedir() }) as string;
      return [[from, to] as const, [scrubbed, to] as const];
    })
    .sort(([a], [b]) => b.length - a.length)
    .flatMap(([from, to]) =>
      forms.map((form) => ({
        from: new RegExp(form(from).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"),
        to: form(to),
      })),
    );
}
