// The instruction files in a project's own folder, one tab each: Add project shows these when the
// folder has some already. Which agent reads each is the engine's answer (`loads`), said for all of
// them at once so nobody has to switch to find out.
import type { ProjectId } from "@mythra/protocol";
import { useState } from "react";
import { Icon } from "../ui/Icon.tsx";
import { Tabs } from "../ui/Tabs.tsx";
import { useFileSwitch } from "./Discard.tsx";
import { useProviderName } from "./data.ts";
import styles from "./Editor.module.css";
import { InstructionFile, type Layer, type Overview } from "./Instructions.tsx";
import { syncFor } from "./Sync.tsx";

const ORDER = ["agents", "claude", "claudeDir", "agentsOverride", "claudeLocal"];

/** The project folder's own files, the shared ones first. */
export function rootFiles(data: Overview): Layer[] {
  const at = (l: Layer) => ORDER.indexOf(String(l.kind));
  return data.layers.filter((l) => l.scope === "project").sort((a, b) => at(a) - at(b));
}

const nameOf = (l: Layer) => l.relPath ?? l.path;

export function RootFiles({
  projectId,
  data,
  onChanged,
}: {
  projectId: ProjectId;
  data: Overview;
  onChanged: () => void;
}) {
  const files = rootFiles(data);
  const provider = useProviderName();
  const shown = useFileSwitch((path) => {
    const l = files.find((f) => f.path === path);
    return l ? nameOf(l) : path;
  });
  const [version, setVersion] = useState(0);
  const current = files.find((l) => l.path === shown.path) ?? files[0];
  if (!current) return null;
  const at = files.indexOf(current);
  const tabs = files.length > 1;
  return (
    <>
      {tabs && (
        <div className={styles.files}>
          <Tabs
            label="Instruction files"
            idPrefix="instructions"
            items={files.map((l, i) => ({
              id: String(i),
              label: nameOf(l),
              icon: <Icon name="file" size={14} />,
            }))}
            value={String(at)}
            onChange={(i) => {
              const to = files[Number(i)];
              if (to) shown.show(to.path, current.path);
            }}
          />
        </div>
      )}
      <ul className={styles.readers}>
        {files.map((l) => (
          <li key={l.path}>
            <span className={styles.path}>{nameOf(l)}</span>
            <span>{readBy(l, data, provider)}</span>
          </li>
        ))}
      </ul>
      <div
        {...(tabs && {
          role: "tabpanel",
          id: `instructions-panel-${at}`,
          "aria-labelledby": `instructions-tab-${at}`,
        })}
      >
        <InstructionFile
          key={`${current.path}:${version}`}
          projectId={projectId}
          data={data}
          layer={current}
          onChanged={() => {
            onChanged();
            setVersion((v) => v + 1);
          }}
          onSaved={onChanged}
          onDirty={shown.onDirty}
          onShow={(p) => shown.show(p, current.path)}
        />
      </div>
      {shown.dialog(current.path)}
    </>
  );
}

/** "Codex reads this. Claude Code gets it through CLAUDE.md." */
function readBy(l: Layer, data: Overview, provider: (id: string) => string): string {
  const by = (how: string) =>
    Object.entries(l.loads ?? {})
      .filter(([, h]) => h === how)
      .map(([id]) => provider(id));
  const direct = by("startup");
  const through = by("imported");
  const points = l.kind === "claude" && syncFor(data, l.path)?.state === "linked";
  const out: string[] = [];
  if (direct.length)
    out.push(
      `${direct.join(" and ")} ${direct.length > 1 ? "read" : "reads"} this${points ? ", and it points to AGENTS.md" : ""}.`,
    );
  if (through.length)
    out.push(
      `${through.join(" and ")} ${through.length > 1 ? "get" : "gets"} it through CLAUDE.md.`,
    );
  if (by("shadowed").length) out.push("AGENTS.override.md is used instead of it.");
  return out.join(" ") || "No agent reads this.";
}
