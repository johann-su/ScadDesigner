// Notes over the viewport: a pin at every place of every note placed on the render (each note in its own colour, the same at all its places; a "?" on a question waiting for an answer; grey once done; faded when the part is in front), the card of the note being written, and the card of the note that is open. A note at several places has a pin at each, numbered 3.1, 3.2… while it is open. The scene says where each pin stands on the screen (PinScreen); this only draws.

import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { useApp, type DraftLocation, type NoteDraft } from "../store";
import type { PinScreen } from "./scene";
import { notePins, type PlacedLocation, type PlacedNote } from "@/core/analysis/place-notes";
import { answerNote, cancelDraft, deleteNote, markNoteDone, noteKind as kindOf, openNoteCard, pinDraft, removeDraftLocation, removeNoteLocation, revealNote, setDraftText } from "../notes";
import { noteStyle } from "../ui";

/** A note's colour, or none for a done one (grey by its class). */
const paint = (n: PlacedNote) => (n.kind === "done" ? {} : noteStyle(n.id));

/** The key a placed note's pin at its `n`th place is followed by (numbers can repeat while a file has a clash). */
export const pinKey = (n: PlacedNote, place = 1) => `${n.file}:${n.line}:${n.id}#${place}`;
/** The key of the draft's `n`th place. */
export const draftKey = (place: number) => `draft#${place}`;

/** `seeThrough`: Shift is held in note mode; the cards fade and let clicks through to the part, to add places under them. */
export function NoteOverlay({ screens, seeThrough = false }: { screens: PinScreen[]; seeThrough?: boolean }) {
  const layer = useRef<HTMLDivElement>(null);
  const size = useSize(layer);
  const notes = useApp((s) => s.notes);
  const draft = useApp((s) => s.draft);
  const openNote = useApp((s) => s.openNote);
  const at = new Map(screens.map((p) => [p.key, p]));
  const open = openNote !== null ? notes?.placed.find((n) => n.id === openNote) : undefined;
  const openAt = open ? notePins(open).map((p) => at.get(pinKey(open, p.n))).find(Boolean) : undefined;
  const draftAt = at.get(draftKey(1));
  return (
    <div className={`note-layer${seeThrough ? " is-see-through" : ""}`} ref={layer}>
      {notes?.placed.flatMap((n) => {
        const pins = notePins(n);
        return pins.map((p) => {
          const screen = at.get(pinKey(n, p.n));
          const label = (n.id === openNote && pins.length > 1 ? `${n.id}.${p.n}` : String(n.id)) + (kindOf(n) === "ask" ? "?" : "");
          return screen ? <NotePin key={pinKey(n, p.n)} note={n} label={label} screen={screen} open={n.id === openNote} /> : null;
        });
      })}
      {draft?.locations.map((_, k) => {
        const screen = at.get(draftKey(k + 1));
        return screen ? (
          <span key={k} className={`note-pin is-draft${screen.hidden ? " is-hidden" : ""}`} style={{ left: screen.x, top: screen.y, ...noteStyle(draft.id) }} aria-hidden>
            <span className="note-pin-badge">{draft.locations.length > 1 ? k + 1 : "+"}</span>
          </span>
        ) : null;
      })}
      {draft && draftAt && <DraftCard draft={draft} place={cardPlace(draftAt, size)} />}
      {!draft && open && openAt && <NoteCard note={open} place={cardPlace(openAt, size)} />}
    </div>
  );
}

function NotePin({ note, label, screen, open }: { note: PlacedNote; label: string; screen: PinScreen; open: boolean }) {
  return (
    <button
      className={`note-pin is-${kindOf(note)}${screen.hidden ? " is-hidden" : ""}${open ? " is-open" : ""}`}
      style={{ left: screen.x, top: screen.y, ...paint(note) }}
      onClick={() => openNoteCard(open ? null : note.id)}
      title={note.text}
      aria-label={`Note ${label}: ${note.text}`}
    >
      <span className="note-pin-badge">{label}</span>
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

function onWords(on: "model" | "target", element: "face" | "edge" | "corner"): string {
  const what = element === "face" ? "" : ` ${element}`;
  return on === "target" ? `On the target${what ? `'s${what}` : ""}` : `On${what}`;
}

/** One place of the draft: what it is on, and the code that made it. */
function DraftPlace({ on, loc, index, count, id }: { on: NoteDraft["on"]; loc: DraftLocation; index: number; count: number; id: number }) {
  if (count === 1) {
    return (
      <>
        <div className="note-card-on">
          <span className="note-card-label">{onWords(on, loc.element)}</span> {loc.surface ?? "…"}
        </div>
        {loc.faces && <div className="note-card-code" title={loc.faces.join("\n")}>between {loc.faces.join(" and ")}</div>}
      </>
    );
  }
  return (
    <li className="note-card-place">
      <span className="note-badge" style={noteStyle(id)}>
        {index + 1}
      </span>
      <span className="note-card-place-text" title={loc.faces ? `between ${loc.faces.join(" and ")}` : undefined}>
        {loc.element !== "face" && <span className="note-card-label">{loc.element} </span>}
        {loc.surface ?? "…"}
        {loc.code && on === "model" && <span className="muted"> · line {loc.code.line}</span>}
      </span>
      <button className="icon-button" onClick={() => removeDraftLocation(index)} title="Take this place away" aria-label={`Take place ${index + 1} away`}>
        ×
      </button>
    </li>
  );
}

function DraftCard({ draft, place }: { draft: NoteDraft; place: CSSProperties }) {
  const message = useApp((s) => s.notesMessage);
  const input = useRef<HTMLTextAreaElement>(null);
  const first = draft.locations[0];
  useEffect(() => input.current?.focus(), [draft.on, first?.tri]);
  const many = draft.locations.length > 1;
  const written = draft.locations.find((l) => l.code)?.code;
  return (
    <div className="note-card" style={place} role="dialog" aria-label="New note">
      {many ? (
        <ul className="note-card-places">
          {draft.locations.map((loc, k) => (
            <DraftPlace key={k} on={draft.on} loc={loc} index={k} count={draft.locations.length} id={draft.id} />
          ))}
        </ul>
      ) : (
        first && <DraftPlace on={draft.on} loc={first} index={0} count={1} id={draft.id} />
      )}
      {written && (
        <div className="note-card-code">
          {draft.on === "model" ? "Written above" : "Nearest code:"} line {written.line} <code>{written.call}</code>
        </div>
      )}
      <textarea
        ref={input}
        rows={3}
        value={draft.text}
        placeholder={draft.on === "model" ? `What should change ${many ? "at these places" : "here"}?` : "What should the model do here?"}
        onChange={(e) => setDraftText(e.target.value)}
        onKeyDown={(e) => {
          // Enter pins, Shift+Enter is a new line; Escape does not drop the note (Cancel does).
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void pinDraft();
          }
        }}
      />
      {message && <p className="note is-warning">{message}</p>}
      <p className="note-card-hint">Enter pins · drag to turn the view · Shift-click adds a place</p>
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

/** What a placed note (or one of its places) is on: the face, or the edge or corner with the faces that meet there. */
function PlacedOn({ on, p }: { on: PlacedNote["on"]; p: PlacedNote | PlacedLocation }) {
  const part = p.edge ?? p.corner;
  if (p.surface) {
    return (
      <div className="note-card-on">
        <span className="note-card-label">{onWords(on, "face")}</span> {p.surface.summary}
      </div>
    );
  }
  if (!part) return null;
  return (
    <div className="note-card-on">
      <span className="note-card-label">{onWords(on, p.element ?? "face")}</span> {part.summary}
      <ul className="note-card-faces">
        {part.faces.map((f, i) => (
          <li key={i}>
            {f.summary}
            {f.code && <span className="muted"> · line {f.code.line}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function NoteCard({ note, place }: { note: PlacedNote; place: CSSProperties }) {
  const message = useApp((s) => s.notesMessage);
  const kind = kindOf(note);
  const places = note.locations;
  return (
    <div className="note-card" style={place} role="dialog" aria-label={`Note ${note.id}`}>
      <div className="note-card-head">
        <span className={`note-badge is-${kind}`} style={paint(note)}>
          {note.id}
        </span>
        <span className="note-card-kind">
          {LABELS[kind]}
          {note.on === "target" && kind !== "done" ? " on the target" : ""}
          {places ? ` · ${places.length} places` : ""}
        </span>
        <button className="note-card-close" onClick={() => openNoteCard(null)} aria-label="Close">
          ×
        </button>
      </div>
      <p className="note-card-text">{note.text || "(no text)"}</p>
      {note.kind === "ask" && (note.answer ? <p className="note-card-answer">Answered: {note.answer}</p> : <AnswerBox id={note.id} />)}
      {places ? (
        <ul className="note-card-places">
          {places.map((l, k) => (
            <li key={k} className="note-card-place">
              <span className={`note-badge is-${kind}`} style={paint(note)}>
                {note.id}.{l.n}
              </span>
              <span className="note-card-place-text">
                <PlacedOn on={note.on} p={l} />
                {l.code && note.on === "model" && !l.edge && !l.corner && <span className="muted">line {l.code.line}</span>}
                {l.warning && <span className="note is-warning">{l.warning}</span>}
              </span>
              <button className="icon-button" onClick={() => void removeNoteLocation(note.id, k)} title="Take this place away" aria-label={`Take place ${note.id}.${l.n} away`}>
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <PlacedOn on={note.on} p={note} />
      )}
      {note.code && (
        <button className="note-card-code is-link" onClick={() => revealNote(note.id)} title="Show the note in the code">
          {places ? "written above " : ""}line {note.code.line} <code>{note.code.call}</code>
        </button>
      )}
      {note.warning && <p className="note is-warning">{note.warning}</p>}
      {message && <p className="note is-warning">{message}</p>}
      <p className="note-card-hint">Shift-click adds a place</p>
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
