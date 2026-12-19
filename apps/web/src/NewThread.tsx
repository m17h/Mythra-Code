import type { EntityOf } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useState } from "react";
import { AnimatedMythraLogo } from "./brand/AnimatedMythraLogo.tsx";
import { useCommand } from "./data/commands.ts";
import { useProviders } from "./data/hooks.ts";

// Create an empty thread only. Sending and the full composer are M2.9.
export function NewThread({
  project,
  open,
}: {
  project: EntityOf<"project">;
  open: (id: ThreadId) => void;
}) {
  const { status, providers } = useProviders();
  const [selected, setSelected] = useState<string>(project.defaultProvider ?? "");
  const provider = providers.get(selected);
  const create = useCommand("thread.create");
  const modes = provider?.capabilities.permissionModes.filter((m) => m.level !== "unknown");
  return (
    <div className="mx-auto max-w-lg">
      <AnimatedMythraLogo />
      <h1>New thread · {project.name}</h1>
      {status?.reason && <p role="alert">{status.reason}</p>}
      <form
        className="grid gap-3"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!provider || provider.id === "unknown") return;
          const form = new FormData(event.currentTarget);
          const response = await create.run({
            projectId: project.id,
            binding: {
              provider: provider.id,
              model: String(form.get("model")).trim(),
              permissionMode: String(form.get("mode")),
            },
            checkout: project.kind === "git" ? { kind: "newWorktree" } : { kind: "projectFolder" },
          });
          if (response) open(response.result.threadId);
        }}
      >
        <label>
          Provider
          <select required value={selected} onChange={(event) => setSelected(event.target.value)}>
            <option value="">Choose a provider</option>
            {[...providers.values()].map((p) => (
              <option key={p.id} value={p.id} disabled={p.status !== "ready" || p.id === "unknown"}>
                {p.id} · {p.status} · {p.auth.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Model ID
          <input
            key={selected}
            name="model"
            required
            defaultValue={selected === project.defaultProvider ? project.defaultModel : ""}
          />
        </label>
        <label>
          Permission mode
          <select key={provider?.id} required name="mode" defaultValue="">
            <option value="">Choose permissions</option>
            {modes?.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label} · {m.level}
              </option>
            ))}
          </select>
        </label>
        <p>
          {project.kind === "git" ? "New worktree" : "Project folder"} · {project.path}
        </p>
        <button
          type="submit"
          disabled={
            create.disabled ||
            provider?.status !== "ready" ||
            status?.phase !== "live" ||
            project.state !== "ready" ||
            project.kind === "unknown"
          }
        >
          Create thread
        </button>
        {create.error && <p role="alert">{create.error}</p>}
      </form>
    </div>
  );
}
