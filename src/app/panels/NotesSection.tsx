// The notes in the code, as a list: what each asks, what it is on and where in the code, whether it is done — and the way to pin a new one. The same notes an agent reads with render.

import { useApp } from "../store";
import { noteStyle, Section } from "../ui";
import { clearDoneNotes, deleteNote, focusNote, markNoteDone, noteKind as kindOf, setNoteMode } from "../notes";
import type { PlacedNote } from "@/core/analysis/place-notes";

function where(n: PlacedNote): string {
  const first = n.locations?.[0];
  const at = first ?? n;
  const what = at.edge ? `edge: ${at.edge.summary}` : at.corner ? at.corner.summary : at.surface ? at.surface.summary : n.on === "target" ? "the target" : "";
  const on = n.locations ? `${n.locations.length} places · ${what}` : what;
  const code = n.code ? `line ${n.code.line}` : "";
  return [n.kind === "ask" && !n.answer ? "waiting for your answer" : "", on, code].filter(Boolean).join(" · ");
}

export function NotesSection() {
  const notes = useApp((s) => s.notes);
  const noteMode = useApp((s) => s.noteMode);
  const openNote = useApp((s) => s.openNote);
  const message = useApp((s) => s.notesMessage);
  const canPin = useApp((s) => !!s.render?.ok || !!s.target);
  if (!canPin && !notes) return null;
  const placed = notes?.placed ?? [];
  const open = placed.filter((n) => n.kind !== "done").length;
  const done = placed.length - open;
  return (
    <Section title="Notes" aside={placed.length ? <span className="muted small">{open} open</span> : undefined}>
      {placed.length === 0 && (
        <p className="muted">Pin a note where something should change. It is written into the code next to the line that made that face, for you or your agent to act on.</p>
      )}
      <div className="button-row">
        <button className={`button${noteMode ? " is-primary" : ""}`} onClick={() => setNoteMode(!noteMode)} disabled={!canPin} aria-pressed={noteMode}>
          {noteMode ? "Click the part…" : "Pin a note"}
        </button>
        {done > 0 && (
          <button className="button is-quiet" onClick={() => void clearDoneNotes()} title="Take the done notes out of the code">
            Clear done ({done})
          </button>
        )}
      </div>
      {message && !noteMode && <p className="note is-warning">{message}</p>}
      {placed.length > 0 && (
        <ul className="notes-list" role="list">
          {placed.map((n) => {
            const kind = kindOf(n);
            return (
              <li key={`${n.file}:${n.line}:${n.id}`} className={`notes-item is-${kind}${n.id === openNote ? " is-open" : ""}`}>
                <button className="notes-row" onClick={() => focusNote(n.id)} title={kind !== "done" ? n.warning : undefined}>
                  <span className={`note-badge is-${kind}`} style={kind === "done" ? undefined : noteStyle(n.id)}>
                    {n.id}
                    {kind === "ask" ? "?" : ""}
                  </span>
                  <span className="notes-text">{n.text || "(no text)"}</span>
                  {/* A done note's warnings no longer matter. */}
                  <span className={`notes-where${n.warning && kind !== "done" ? " is-warning" : ""}`}>{where(n) || (kind !== "done" ? n.warning : "")}</span>
                </button>
                <div className="notes-actions">
                  <button className="icon-button" onClick={() => void markNoteDone(n.id, n.kind !== "done")} title={n.kind === "done" ? "Reopen" : "Mark done"} aria-label={n.kind === "done" ? `Reopen note ${n.id}` : `Mark note ${n.id} done`}>
                    {n.kind === "done" ? "↺" : "✓"}
                  </button>
                  <button className="icon-button" onClick={() => void deleteNote(n.id)} title="Delete" aria-label={`Delete note ${n.id}`}>
                    ×
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {notes?.problems.map((p, i) => (
        <p key={i} className="note is-warning">
          {p.file}:{p.line} — {p.message}
        </p>
      ))}
    </Section>
  );
}
