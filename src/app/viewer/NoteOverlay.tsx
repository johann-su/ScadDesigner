// Notes over the viewport: a pin for every note placed on the render (amber for a note, blue for a question from the agent, grey once done; faded when the part is in front), the card of the note being written, and the card of the note that is open. The scene says where each pin stands on the screen (PinScreen); this only draws.

import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { useApp, type NoteDraft } from "../store";
import type { PinScreen } from "./scene";
import type { PlacedNote } from "@/core/analysis/place-notes";
import { answerNote, cancelDraft, deleteNote, markNoteDone, noteKind as kindOf, openNoteCard, pinDraft, revealNote, setDraftText } from "../notes";

/** The key a placed note's pin is followed by (numbers can repeat while a file has a clash). */
export const pinKey = (n: PlacedNote) => `${n.file}:${n.line}:${n.id}`;
export const DRAFT_KEY = "draft";

export function NoteOverlay({ screens }: { screens: PinScreen[] }) {
  const layer = useRef<HTMLDivElement>(null);
  const size = useSize(layer);
  const notes = useApp((s) => s.notes);
  const draft = useApp((s) => s.draft);
  const openNote = useApp((s) => s.openNote);
  const at = new Map(screens.map((p) => [p.key, p]));
  const open = openNote !== null ? notes?.placed.find((n) => n.id === openNote) : undefined;
  const openAt = open ? at.get(pinKey(open)) : undefined;
  const draftAt = at.get(DRAFT_KEY);
  return (
    <div className="note-layer" ref={layer}>
      {notes?.placed.map((n) => {
        const p = at.get(pinKey(n));
        return p ? <NotePin key={pinKey(n)} note={n} screen={p} open={n.id === openNote} /> : null;
      })}
      {draft && draftAt && (
        <>
          <span className={`note-pin is-draft${draftAt.hidden ? " is-hidden" : ""}`} style={{ left: draftAt.x, top: draftAt.y }} aria-hidden>
            <span className="note-pin-badge">+</span>
          </span>
          <DraftCard draft={draft} place={cardPlace(draftAt, size)} />
        </>
      )}
      {!draft && open && openAt && <NoteCard note={open} place={cardPlace(openAt, size)} />}
    </div>
  );
}

function NotePin({ note, screen, open }: { note: PlacedNote; screen: PinScreen; open: boolean }) {
  return (
    <button
      className={`note-pin is-${kindOf(note)}${screen.hidden ? " is-hidden" : ""}${open ? " is-open" : ""}`}
      style={{ left: screen.x, top: screen.y }}
      onClick={() => openNoteCard(open ? null : note.id)}
      title={note.text}
      aria-label={`Note ${note.id}: ${note.text}`}
    >
      <span className="note-pin-badge">{note.id}</span>
    </button>
  );
}

function useSize(ref: RefObject<HTMLElement | null>): { w: number; h: number } {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

const CARD_W = 294;
const CARD_H = 250;

/** Right of the pin's disc, or left of the pin where that leaves the viewport; kept inside it either way, below the top bar. */
function cardPlace(p: PinScreen, size: { w: number; h: number }): CSSProperties {
  let left = p.x + 40;
  if (left + CARD_W > size.w - 8) left = p.x - 20 - CARD_W;
  left = Math.max(8, Math.min(left, size.w - CARD_W - 8));
  const top = Math.max(52, Math.min(p.y - 34, size.h - CARD_H));
  return { left: Math.round(left), top: Math.round(top) };
}

function DraftCard({ draft, place }: { draft: NoteDraft; place: CSSProperties }) {
  const message = useApp((s) => s.notesMessage);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => input.current?.focus(), [draft.on, draft.tri]);
  return (
    <div className="note-card" style={place} role="dialog" aria-label="New note">
      <div className="note-card-on">
        <span className="note-card-label">{onWords(draft.on, draft.element)}</span> {draft.surface ?? "…"}
      </div>
      {draft.faces && <div className="note-card-code" title={draft.faces.join("\n")}>between {draft.faces.join(" and ")}</div>}
      {draft.code && (
        <div className="note-card-code">
          {draft.on === "model" ? "Written above" : "Nearest code:"} line {draft.code.line} <code>{draft.code.call}</code>
        </div>
      )}
      <textarea
        ref={input}
        rows={3}
        value={draft.text}
        placeholder={draft.on === "model" ? "What should change here?" : "What should the model do here?"}
        onChange={(e) => setDraftText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void pinDraft();
          } else if (e.key === "Escape") {
            e.preventDefault();
            cancelDraft();
          }
        }}
      />
      {message && <p className="note is-warning">{message}</p>}
      <div className="note-card-actions">
        <button className="button is-quiet" onClick={cancelDraft}>
          Cancel
        </button>
        <button className="button is-primary" disabled={!draft.text.trim()} onClick={() => void pinDraft()}>
          Pin note
        </button>
      </div>
    </div>
  );
}

const LABELS = { note: "Note", ask: "Question from the agent", answered: "Question from the agent", done: "Done" } as const;

function onWords(on: "model" | "target", element: "face" | "edge" | "corner"): string {
  const what = element === "face" ? "" : ` ${element}`;
  return on === "target" ? `On the target${what ? `'s${what}` : ""}` : `On${what}`;
}

function NoteCard({ note, place }: { note: PlacedNote; place: CSSProperties }) {
  const message = useApp((s) => s.notesMessage);
  const kind = kindOf(note);
  return (
    <div className="note-card" style={place} role="dialog" aria-label={`Note ${note.id}`}>
      <div className="note-card-head">
        <span className={`note-badge is-${kind}`}>{note.id}</span>
        <span className="note-card-kind">
          {LABELS[kind]}
          {note.on === "target" && kind !== "done" ? " on the target" : ""}
        </span>
        <button className="note-card-close" onClick={() => openNoteCard(null)} aria-label="Close">
          ×
        </button>
      </div>
      <p className="note-card-text">{note.text || "(no text)"}</p>
      {note.kind === "ask" && (note.answer ? <p className="note-card-answer">Answered: {note.answer}</p> : <AnswerBox id={note.id} />)}
      {note.surface && (
        <div className="note-card-on">
          <span className="note-card-label">On</span> {note.surface.summary}
        </div>
      )}
      {(note.edge ?? note.corner) && (
        <div className="note-card-on">
          <span className="note-card-label">{onWords("model", note.element ?? "face")}</span> {(note.edge ?? note.corner)!.summary}
          <ul className="note-card-faces">
            {(note.edge ?? note.corner)!.faces.map((f, i) => (
              <li key={i}>
                {f.summary}
                {f.code && <span className="muted"> · line {f.code.line}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {note.code && (
        <button className="note-card-code is-link" onClick={() => revealNote(note.id)} title="Show the note in the code">
          line {note.code.line} <code>{note.code.call}</code>
        </button>
      )}
      {note.warning && <p className="note is-warning">{note.warning}</p>}
      {message && <p className="note is-warning">{message}</p>}
      <div className="note-card-actions">
        <button className="button is-quiet" onClick={() => void deleteNote(note.id)}>
          Delete
        </button>
        {note.kind === "done" ? (
          <button className="button" onClick={() => void markNoteDone(note.id, false)}>
            Reopen
          </button>
        ) : (
          <button className="button" onClick={() => void markNoteDone(note.id, true)}>
            Mark done
          </button>
        )}
      </div>
    </div>
  );
}

function AnswerBox({ id }: { id: number }) {
  const [text, setText] = useState("");
  return (
    <div className="note-card-answer-box">
      <textarea
        rows={2}
        value={text}
        placeholder="Your answer"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void answerNote(id, text);
          }
        }}
      />
      <button className="button" disabled={!text.trim()} onClick={() => void answerNote(id, text)}>
        Answer
      </button>
    </div>
  );
}
