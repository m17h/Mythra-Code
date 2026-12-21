// Add project › Instructions: a project with AGENTS.md shows it (editable, with the sync switch);
// one without starts from what Mythra found, a copy of another project's, or nothing. Next saves
// the new AGENTS.md (it must not exist yet: expectedRevision null) and, when asked, links CLAUDE.md.
import type { ProjectId } from "@mythra/protocol";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { userProjects } from "../data/chats.ts";
import { useClient, useProjects } from "../data/hooks.ts";
import { Menu, MenuItem } from "../ui/Menu.tsx";
import { starterInstructions } from "./config.ts";
import { message, useEngineQuery, useInstructions, useProjectTopic } from "./data.ts";
import styles from "./Editor.module.css";
import { Editor } from "./Editor.tsx";
import { toEditorFile } from "./Instructions.tsx";
import { Cards, Group, Loading, Problem, parts, SectionHead, Switch } from "./parts.tsx";
import type { StepHandle } from "./SetupFolder.tsx";
import { relTo, SyncNote, SyncSwitch, syncFor } from "./Sync.tsx";

type Start = "found" | "copy" | "none";

export function InstructionsStep({
  projectId,
  handle,
}: {
  projectId: ProjectId;
  handle: RefObject<StepHandle | null>;
}) {
  const overview = useInstructions(projectId);
  const data = overview.data;
  const agents = data?.layers.find((l) => l.scope === "project" && l.relPath === "AGENTS.md");
  useEffect(() => {
    handle.current = null;
  }, [handle]);
  if (overview.error) return <Problem text={overview.error} retry={overview.refresh} />;
  if (!data) return <Loading />;
  if (agents) {
    const sync = syncFor(data, agents.path);
    return (
      <>
        <SectionHead
          title="Instructions"
          sub="This project already has AGENTS.md. Agents read it before they start; edit it here if you like."
        />
        <Group>
          <Editor
            projectId={projectId}
            file={toEditorFile(agents)}
            note={
              sync && (
                <SyncNote
                  projectId={projectId}
                  root={data.projectRoot}
                  sync={sync}
                  onDone={overview.refresh}
                />
              )
            }
            foot={
              sync && (
                <SyncSwitch
                  projectId={projectId}
                  root={data.projectRoot}
                  sync={sync}
                  onDone={overview.refresh}
                />
              )
            }
            onSaved={overview.refresh}
          />
        </Group>
      </>
    );
  }
  return <NewInstructions projectId={projectId} handle={handle} />;
}

function NewInstructions({
  projectId,
  handle,
}: {
  projectId: ProjectId;
  handle: RefObject<StepHandle | null>;
}) {
  const client = useClient();
  const { project, runConfig } = useProjectTopic(projectId);
  const suggest = useEngineQuery("checks.suggest", { projectId });
  const { projects } = useProjects();
  const others = userProjects(projects).filter((p) => p.id !== projectId && p.state === "ready");
  const found = useMemo(
    () =>
      starterInstructions({
        name: project?.name ?? "This project",
        run: runConfig?.run,
        beforeEachRun: runConfig?.beforeEachRun,
        checks: (suggest.data?.suggestions ?? []).slice(0, 3).map((s) => s.command),
      }),
    [project?.name, runConfig, suggest.data],
  );
  const [start, setStart] = useState<Start>("found");
  const [text, setText] = useState<string>();
  const [copied, setCopied] = useState<string>();
  const [link, setLink] = useState(true);
  const [error, setError] = useState<string>();
  const draft = text ?? found;

  const copyFrom = async (otherId: string, name: string) => {
    setError(undefined);
    try {
      const r = await client.call("instructions.read", {
        projectId: otherId as ProjectId,
        path: "AGENTS.md",
      });
      if (!r.exists) return setError(`${name} has no AGENTS.md to copy.`);
      setStart("copy");
      setCopied(name);
      setText(String(r.text));
    } catch (err) {
      setError(message(err));
    }
  };

  // Next and Done write the file; a stale view (someone created it meanwhile) is refused.
  const live = useRef({ start, draft, link });
  live.current = { start, draft, link };
  useEffect(() => {
    handle.current = {
      beforeLeave: async () => {
        const { start: s, draft: d, link: l } = live.current;
        if (s === "none" || !d.trim()) return true;
        try {
          await client.call("instructions.write", {
            projectId,
            relPath: "AGENTS.md",
            text: d,
            expectedRevision: null,
          });
          if (l) {
            const o = await client.call("instructions.overview", { projectId });
            const sync = o.sync.find((x) => relTo(o.projectRoot, x.dir) === "");
            if (sync && (sync.state === "agentsOnly" || sync.state === "mirrored")) {
              await client.call("instructions.link", {
                projectId,
                dir: "",
                expected: {
                  agents: sync.agents.revision ? String(sync.agents.revision) : null,
                  claude: sync.claude.revision ? String(sync.claude.revision) : null,
                },
              });
            }
          }
          return true;
        } catch (err) {
          setError(message(err));
          return false;
        }
      },
    };
    return () => {
      handle.current = null;
    };
  }, [client, handle, projectId]);

  const lines = Math.max(1, draft.split("\n").length);
  return (
    <>
      <SectionHead
        title="Instructions"
        sub="Agents read AGENTS.md before they start. CLAUDE.md can import it, so Claude Code and Codex read one copy."
      />
      <Group>
        <Cards<Start>
          label="Start from"
          value={start}
          onChange={(s) => {
            setStart(s);
            if (s === "found") setText(undefined);
          }}
          options={[
            {
              value: "found",
              title: "Start from what Mythra found",
              desc: "Run and check commands, filled in from the project.",
            },
            {
              value: "copy",
              title: "Copy from a project",
              desc: copied
                ? `Copied from ${copied}.`
                : others.length
                  ? "Pick one below."
                  : "No other projects yet.",
            },
            {
              value: "none",
              title: "None for now",
              desc: "You can add them later, in the project's settings.",
            },
          ]}
        />
        {start === "copy" && others.length > 0 && (
          <p className={parts.src}>
            <Menu
              label="Copy AGENTS.md from"
              trigger={(p) => (
                <button {...p} type="button" className={parts.linkBtn}>
                  {copied ? `Copy from another project` : "Choose a project to copy from"}
                </button>
              )}
            >
              {others.map((p) => (
                <MenuItem key={p.id} onSelect={() => void copyFrom(p.id, p.name)}>
                  {p.name}
                </MenuItem>
              ))}
            </Menu>
          </p>
        )}
      </Group>
      {start !== "none" && (
        <Group>
          <div className={styles.editor}>
            <div className={styles.head}>
              <span className={styles.path}>AGENTS.md</span>
              <span className={styles.meta}>new · saved when you go on</span>
            </div>
            <div className={styles.body}>
              <pre className={styles.gutter} aria-hidden="true">
                {Array.from({ length: lines }, (_, i) => i + 1).join("\n")}
              </pre>
              <textarea
                className={styles.text}
                aria-label="AGENTS.md"
                value={draft}
                spellCheck={false}
                wrap="off"
                rows={lines}
                onChange={(e) => setText(e.target.value)}
              />
            </div>
            <div className={styles.foot}>
              <Switch on={link} label="Have CLAUDE.md import AGENTS.md" onChange={setLink} />
              <span>Have CLAUDE.md import it, so Claude Code reads the same rules</span>
            </div>
          </div>
        </Group>
      )}
      {error && <Problem text={error} />}
    </>
  );
}
