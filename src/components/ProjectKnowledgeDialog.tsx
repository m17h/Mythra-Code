import { useEffect, useRef, useState } from "react";
import { BookOpen, X } from "lucide-react";
import { useModalFocus } from "../hooks/useModalFocus";
import { confirmDialog } from "../lib/confirmDialog";
import {
  KNOWLEDGE_LIMIT, KNOWLEDGE_SECTIONS, emptyProjectNotes, forgetProjectNotes,
  knowledgeLength, knowledgePreview, knowledgeProblem, readProjectNotes, saveProjectNotes,
  type ProjectNotes,
} from "../lib/projectKnowledge";
import type { Project } from "../types";
import { SwitchTrack } from "./Switch";
import "./ProjectKnowledgeDialog.css";

export function ProjectKnowledgeDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [original] = useState(() => readProjectNotes(project));
  const [notes, setNotes] = useState(() => original ?? emptyProjectNotes());
  const [review, setReview] = useState(false);
  const [error, setError] = useState("");
  const dirty = !!original && JSON.stringify(original) !== JSON.stringify(notes);
  const preview = knowledgePreview(notes);
  const wasIncluded = !!original && Boolean(knowledgePreview(original));
  const problem = knowledgeProblem(notes);
  const count = knowledgeLength(notes);

  const close = async () => {
    if (!dirty || await confirmDialog("Discard your edits to project knowledge?", { confirmLabel: "Discard edits", cancelLabel: "Keep editing", tone: "danger" })) {
      if (dialog.current) onClose();
    }
  };
  useModalFocus(dialog, true, { onEscape: () => review ? setReview(false) : void close() });
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [review]);

  const save = () => {
    if (!original || !dialog.current || problem || (preview && !review)) return;
    try {
      saveProjectNotes(project, notes);
      onClose();
    } catch {
      setError("The changes may already apply here, but the local copy could not be updated. Try saving again.");
    }
  };
  const remove = async () => {
    if (!await confirmDialog(`Delete all notes for “${project.name}”?\n\nEarlier conversations and instruction records may keep copies already sent.`, { confirmLabel: "Delete notes", tone: "danger" }) || !dialog.current) return;
    try {
      forgetProjectNotes(project);
      onClose();
    } catch {
      setError("The local copy could not be cleared. Try deleting again.");
    }
  };

  return <div className="modal-backdrop project-knowledge-backdrop" onMouseDown={(event) => {
    if (event.target === event.currentTarget) void close();
  }}>
    <div className="project-knowledge-dialog" role="dialog" aria-modal="true" aria-labelledby="project-knowledge-title" ref={dialog}>
      <div className="project-knowledge-head">
        <BookOpen size={16} aria-hidden="true" />
        <div>
          <h2 id="project-knowledge-title" tabIndex={-1} data-autofocus ref={heading}>{review ? "Review what agents will receive" : "Project knowledge"}</h2>
          <small title={project.path}>{project.name} · {project.path}</small>
        </div>
        <button className="icon-button" type="button" aria-label="Close project knowledge" onClick={() => void close()}><X size={16} /></button>
      </div>
      <div className="project-knowledge-content" key={review ? "review" : "edit"}>
        {!original ? <p role="alert">Saved notes could not be read. No notes from this record will be sent. You can close this window to preserve the record or delete it.</p>
          : review ? <>
            <p>Each new turn in this project and its worktrees will include the text below. Any provider you use can receive it, including through managed sub-agents, schedules, workflows and work started from a paired computer.</p>
            <p>Only include information you’re comfortable sharing. Earlier conversations and instruction records may keep copies after you turn sharing off.</p>
            <pre tabIndex={0} aria-label="Project knowledge preview">{preview}</pre>
          </> : <>
            <p>Keep notes on this computer. Turn on <strong>Include</strong> for sections to send with project work. You’ll review them before saving. Keep credentials out of notes.</p>
            {wasIncluded && <p>Previously included notes stay active until you save changes.</p>}
            {KNOWLEDGE_SECTIONS.map(({ id, name, hint }) => {
              const { text, included } = notes[id];
              const update = (next: ProjectNotes[typeof id]) => setNotes({ ...notes, [id]: next });
              return <div key={id} className="project-knowledge-section">
                <div>
                  <label htmlFor={`knowledge-${id}`}>{name}</label>
                  <button type="button" role="switch" aria-label={`Include ${name} in project turns`} aria-checked={included}
                    disabled={!text.trim()} onClick={() => update({ text, included: !included })}>
                    Include <SwitchTrack size="sm" on={included} />
                  </button>
                </div>
                <textarea id={`knowledge-${id}`} rows={2} value={text} placeholder={hint} onChange={(event) => {
                  const value = event.target.value;
                  update({ text: value, included: included && !!value.trim() });
                }} />
              </div>;
            })}
          </>}
      </div>
      {(error || problem) && <p className="project-knowledge-error" role="alert">{error || problem}</p>}
      <div className="project-knowledge-actions">
        {!review && (original === null || knowledgeLength(original) > 0) &&
          <button className="secondary-button danger" type="button" onClick={() => void remove()}>Delete all</button>}
        {original && <small>{review ? `${preview.length.toLocaleString()} characters to send` : `${count.toLocaleString()} / ${KNOWLEDGE_LIMIT.toLocaleString()}`}</small>}
        <button type="button" className="secondary-button" onClick={() => review ? setReview(false) : void close()}>{review ? "Back" : dirty ? "Cancel" : "Close"}</button>
        {original && (preview || dirty) && <button key={review ? "confirm" : "next"} className="primary-button" type="button" disabled={!!problem} onClick={() => {
          if (preview && !review) setReview(true);
          else if (dirty) save();
          else onClose();
        }}>{review ? dirty ? "Save and include" : "Done" : preview ? "Review" : wasIncluded ? "Save and stop sharing" : "Save locally"}</button>}
      </div>
    </div>
  </div>;
}
