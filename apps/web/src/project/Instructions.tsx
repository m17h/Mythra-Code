// A project's instructions (M3.17): every file agents read, in the order they read it (your own
// rules from Agent Relay, then the project's AGENTS.md and CLAUDE.md, then folders'), with the
// project's files editable and CLAUDE.md kept importing AGENTS.md when the user wants (0004).
import type { CallResult } from "@mythra/client";
import type { ProjectId } from "@mythra/protocol";
import { type FormEvent, useState } from "react";
import { useCommand } from "../data/commands.ts";
import { Button } from "../ui/Button.tsx";
import { TextField } from "../ui/Field.tsx";
import { Icon } from "../ui/Icon.tsx";
import { useFileSwitch } from "./Discard.tsx";
import { useInstructions, useProviderName } from "./data.ts";
import styles from "./Editor.module.css";
import { Editor, type EditorFile } from "./Editor.tsx";
import { Calm, Loading, Problem, SectionHead } from "./parts.tsx";
import { SyncNote, SyncSwitch, syncFor } from "./Sync.tsx";

export type Overview = CallResult<"instructions.overview">;
export type Layer = Overview["layers"][number];

const LOADS: Record<string, string> = {
  startup: "at start",
  onDemand: "in its folder",
  imported: "imported",
  injected: "added by Mythra",
  shadowed: "overridden",
};

function loadsText(layer: Layer, provider: (id: string) => string): string {
  return Object.entries(layer.loads ?? {})
    .filter(([, how]) => how && how !== "no")
    .map(([id, how]) => `${provider(id)} ${LOADS[String(how)] ?? how}`)
    .join(" · ");
}

const base = (p: string) => p.split(/[\\/]/).pop() ?? p;
/** The last folder and the file name, so a long home path fits the list (the full path is the tooltip). */
const tail = (p: string) => {
  const parts = p.split(/[\\/]/);
  return parts.length > 2 ? `…${p.slice(p.length - parts.slice(-2).join("/").length - 1)}` : p;
};

function titleOf(l: Layer): string {
  if (l.scope === "global") return "Your rules";
  if (l.scope === "ancestor") return `Above the project · ${base(l.path)}`;
  return l.relPath ?? base(l.path);
}

function toEditorFile(l: Layer): EditorFile {
  return {
    readPath: l.relPath ?? l.path,
    relPath: l.readOnly ? null : l.relPath,
    label: l.relPath ?? l.path,
    readOnly: !l.readOnly
      ? undefined
      : l.scope === "global"
        ? "Read only here · Agent Relay keeps it"
        : l.scope === "ancestor"
          ? "Read only · it's above this project"
          : "Read only · it links to a file outside the project",
  };
}

/** One file from the overview, with what keeps CLAUDE.md and AGENTS.md together under it. */
export function InstructionFile({
  projectId,
  data,
  layer,
  onChanged,
  onSaved,
  onDirty,
  onShow,
}: {
  projectId: ProjectId;
  data: Overview;
  layer: Layer;
  /** The sync controls rewrote files. */
  onChanged: () => void;
  onSaved: () => void;
  onDirty: (dirty: boolean) => void;
  onShow: (path: string) => void;
}) {
  const sync = layer.readOnly ? undefined : syncFor(data, layer.path);
  const at = sync && { projectId, root: data.projectRoot, sync, onDone: onChanged };
  const agents =
    sync?.state === "linked" && layer.kind !== "agents"
      ? data.layers.find((l) => l.kind === "agents" && syncFor(data, l.path) === sync)
      : undefined;
  return (
    <Editor
      projectId={projectId}
      file={toEditorFile(layer)}
      note={at && <SyncNote {...at} />}
      foot={at && <SyncSwitch {...at} />}
      onSaved={onSaved}
      onDirty={onDirty}
      onShowAgents={agents && (() => onShow(agents.path))}
    />
  );
}

export function InstructionsSection({ projectId }: { projectId: ProjectId }) {
  const overview = useInstructions(projectId);
  const provider = useProviderName();
  const [version, setVersion] = useState(0);
  const data = overview.data;
  const layers = data?.layers ?? [];
  const files = useFileSwitch((p) => {
    const l = layers.find((x) => x.path === p);
    return l ? titleOf(l) : base(p);
  });
  const rootAgents = layers.find((l) => l.scope === "project" && l.relPath === "AGENTS.md");
  const current =
    layers.find((l) => l.path === files.path) ??
    rootAgents ??
    layers.find((l) => l.scope === "project") ??
    layers[0];
  const refresh = () => {
    overview.refresh();
    setVersion((v) => v + 1);
  };
  return (
    <>
      <SectionHead
        title="Instructions"
        sub="What every agent reads before it starts, in this order. When CLAUDE.md imports AGENTS.md, Claude Code and Codex read the same rules."
      />
      {overview.error && <Problem text={overview.error} retry={overview.refresh} />}
      {!data && !overview.error && <Loading />}
      {data?.problems.map((p) => (
        <Calm key={`${p.kind}:${p.path ?? ""}`}>{p.detail}</Calm>
      ))}
      {data && (
        <div className={styles.md}>
          <div>
            <div className={styles.layers} role="listbox" aria-label="Instruction files">
              {layers.map((l, i) => {
                const s = syncFor(data, l.path);
                const differ = s?.state === "diverged";
                return (
                  <button
                    key={l.path}
                    type="button"
                    role="option"
                    aria-selected={l === current}
                    className={styles.lyr}
                    title={l.path}
                    onClick={() => files.show(l.path, current?.path)}
                  >
                    <span className={styles.n}>{i + 1}</span>
                    <span className={styles.t}>{titleOf(l)}</span>
                    <span className={differ ? `${styles.s} ${styles.needs}` : styles.s}>
                      {differ
                        ? "Differ"
                        : l.scope === "global"
                          ? "Agent Relay"
                          : s?.state === "linked"
                            ? "In sync"
                            : l.readOnly
                              ? "Read only"
                              : ""}
                    </span>
                    <span className={styles.d}>
                      {l.scope === "global" ? `${tail(l.path)} · ` : ""}
                      {loadsText(l, provider) || "No agent reads it from here"}
                    </span>
                  </button>
                );
              })}
            </div>
            {!rootAgents && (
              <CreateFile projectId={projectId} relPath="AGENTS.md" onDone={refresh} />
            )}
            <AddFolderRules projectId={projectId} onDone={refresh} />
            <p className={styles.mergeNote}>
              Later files add to earlier ones and win where they disagree.
            </p>
          </div>
          {current ? (
            <InstructionFile
              key={`${current.path}:${version}`}
              projectId={projectId}
              data={data}
              layer={current}
              onChanged={refresh}
              onSaved={overview.refresh}
              onDirty={files.onDirty}
              onShow={(p) => files.show(p, current.path)}
            />
          ) : (
            <Calm>
              No instruction files yet. Create AGENTS.md to give every agent the same rules.
            </Calm>
          )}
          {files.dialog(current?.path)}
        </div>
      )}
    </>
  );
}

function CreateFile({
  projectId,
  relPath,
  text = "",
  onDone,
}: {
  projectId: ProjectId;
  relPath: string;
  text?: string;
  onDone: () => void;
}) {
  const write = useCommand("instructions.write");
  return (
    <>
      <button
        type="button"
        className={styles.add}
        disabled={write.disabled}
        onClick={async () => {
          if (await write.run({ projectId, relPath, text, expectedRevision: null })) onDone();
        }}
      >
        <Icon name="plus" size={14} />
        Create {relPath}
      </button>
      {write.error && <Problem text={write.error} />}
    </>
  );
}

function AddFolderRules({ projectId, onDone }: { projectId: ProjectId; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [folder, setFolder] = useState("");
  const write = useCommand("instructions.write");
  const clean = folder
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!clean) return;
    const done = await write.run({
      projectId,
      relPath: `${clean}/AGENTS.md`,
      text: `# ${clean}\n\n`,
      expectedRevision: null,
    });
    if (!done) return;
    setOpen(false);
    setFolder("");
    onDone();
  };
  if (!open) {
    return (
      <button type="button" className={styles.add} onClick={() => setOpen(true)}>
        <Icon name="plus" size={14} />
        Add rules for a folder
      </button>
    );
  }
  return (
    <form className={styles.addForm} onSubmit={submit}>
      <TextField
        data-autofocus=""
        autoFocus
        label="Folder, inside the project"
        placeholder="packages/core"
        value={folder}
        spellCheck={false}
        onChange={(e) => setFolder(e.target.value)}
        error={write.error}
        hint="Agents working in it read its AGENTS.md too."
      />
      <span className={styles.formActions}>
        <Button size="sm" variant="key" type="submit" busy={write.pending} disabled={!clean}>
          Create AGENTS.md
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </span>
    </form>
  );
}
