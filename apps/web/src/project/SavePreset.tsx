// Saving the settings on screen as a preset of your own, and deleting one (presets.save/remove).
// User presets live in the engine's database, not in any project (decisions/0004).
import type { EffectiveAgentSettings } from "@mythra/protocol";
import { type FormEvent, useState } from "react";
import { useCommand } from "../data/commands.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { TextField } from "../ui/Field.tsx";
import { parts } from "./parts.tsx";

const BUILTIN = new Set(["careful", "fast", "autonomous"]);

/** A stable id from a name; never one of the built-in ids, which can't be replaced. */
export function presetId(label: string): string {
  const slug =
    label
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "preset";
  return BUILTIN.has(slug) ? `my-${slug}` : slug;
}

export function SavePreset({
  effective,
  onSaved,
}: {
  effective: EffectiveAgentSettings;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [description, setDescription] = useState("");
  const save = useCommand("presets.save");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const name = label.trim();
    if (!name) return;
    const { access, roles, subagents, followUps } = effective;
    const done = await save.run({
      preset: {
        id: presetId(name),
        label: name,
        description: description.trim(),
        settings: { access, roles, subagents, followUps } as never,
      },
    });
    if (!done) return;
    setOpen(false);
    setLabel("");
    setDescription("");
    onSaved();
  };
  return (
    <>
      <button type="button" className={parts.linkBtn} onClick={() => setOpen(true)}>
        Save as a preset…
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Save as a preset"
        description="Keeps these roles, permissions, sub-agent and follow-up settings under a name, for any project on this PC."
        actions={
          <>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="key"
              type="submit"
              form="save-preset"
              busy={save.pending}
              disabled={save.disabled || !label.trim()}
            >
              Save preset
            </Button>
          </>
        }
      >
        <form
          id="save-preset"
          onSubmit={submit}
          style={{ display: "grid", gap: "var(--sp-16)", marginTop: "var(--sp-16)" }}
        >
          <TextField
            data-autofocus=""
            label="Name"
            placeholder="Night shift"
            spellCheck
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            error={save.error}
          />
          <TextField
            label="What it's for"
            placeholder="Full access, few helpers, wakes me when checks pass."
            spellCheck
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </form>
      </Dialog>
    </>
  );
}

export function RemovePreset({ id, onRemoved }: { id: string; onRemoved: () => void }) {
  const remove = useCommand("presets.remove");
  return (
    <button
      type="button"
      className={parts.linkBtn}
      disabled={remove.disabled}
      onClick={async () => {
        if (await remove.run({ id })) onRemoved();
      }}
    >
      Delete this preset
    </button>
  );
}
