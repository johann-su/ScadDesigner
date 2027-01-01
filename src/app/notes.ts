// Notes in the browser: read from the rendered sources after every render, placed on it by the analysis worker (the same placement the MCP tools use), pinned in the viewport, and written back into the code — a new note above the line that made the face clicked (or at the top, for one on the target), done, reopened, answered, removed. The code is where notes live: an agent reads them there, and edits to a linked file reach it at once.

import { useApp, type DraftLocation } from "./store";
import { analysis, syncModel } from "./analysis-client";
import { focusRegion, revealLine, writeSource } from "./actions";
import type { Described, SnapData } from "./analysis.worker";
import type { NoteHit } from "./viewer/scene";
import { collectNotes, type Note } from "@/core/scad/notes";
import { insertAnswer, insertNoteAbove, insertTargetNote, nextNoteId, removeNotes, setNoteDone, setNoteLocations } from "@/core/scad/note-edit";
import { notePins, type PlacedNote } from "@/core/analysis/place-notes";

const set = useApp.setState;
const get = useApp.getState;

let placing = 0;

/** Read the notes from the last render's sources and place them on it. */
export async function refreshNotes(): Promise<void> {
  const { render, renderedFiles, renderSeq } = get();
  const seq = ++placing;
  if (!render || !renderedFiles) return set({ notes: null });
  const { notes, problems } = collectNotes(renderedFiles, render.trace?.result.parsed);
  if (notes.length === 0) return set({ notes: problems.length ? { list: [], placed: [], problems, renderSeq, nextId: 1 } : null });
  const items = notes.map((note) => ({ note, ownerTags: note.owner && render.trace ? render.trace.tagsAt(note.file, note.owner.nameStart) : null }));
  try {
    await syncModel();
    const placed = await analysis.call<PlacedNote[]>({ method: "placeNotes", items, sites: render.tags, noModel: render.ok ? undefined : "the render failed", traceNote: render.traceNote });
    if (seq !== placing) return;
    set({ notes: { list: notes, placed, problems, renderSeq, nextId: nextNoteId(renderedFiles) } });
  } catch (err) {
    if (seq === placing) set({ notesMessage: `Could not place the notes: ${(err as Error).message}` });
  }
}

let snapFor: { render: unknown; target: unknown } | null = null;

/** The faces, edges and corners of the model and the target, for note mode to snap to and for a note's places to be lit up — fetched when note mode is on or a note is open, once per render and target. */
async function loadSnap(): Promise<void> {
  const { render, target, noteMode, openNote } = get();
  if ((!noteMode && openNote === null) || (snapFor && snapFor.render === render && snapFor.target === target)) return;
  const asked = (snapFor = { render, target });
  try {
    await syncModel();
    const [model, onTarget] = await Promise.all([
      render?.ok ? analysis.call<SnapData | null>({ method: "snap", on: "model" }) : null,
      target ? analysis.call<SnapData | null>({ method: "snap", on: "target" }) : null,
    ]);
    if (snapFor === asked) set({ snap: { model, target: onTarget } });
  } catch {
    // Without edges to snap to, notes still go on faces.
  }
}

// Placed again whenever what they stand on changes. (setTarget hands the worker the new target before the store changes.)
useApp.subscribe((s, prev) => {
  if (s.render !== prev.render || s.target !== prev.target) void refreshNotes();
  const wanted = s.noteMode || s.openNote !== null;
  if (wanted && (!(prev.noteMode || prev.openNote !== null) || s.render !== prev.render || s.target !== prev.target)) void loadSnap();
});

export function setNoteMode(on: boolean) {
  set({ noteMode: on, ...(on ? { openNote: null } : { draft: null }), notesMessage: null });
}

/** A click in note mode. With Shift it adds a place: to the note being written, or — with a note's card open — to that note. Otherwise it starts a note there (keeping the text of one being written). A face is described by the worker; an edge or a corner comes described from the snap. */
export async function startDraft(hit: NoteHit, add = false): Promise<void> {
  const { render, draft, openNote } = get();
  if (add && !draft && openNote !== null) return addNoteLocation(openNote, hit);
  const site = hit.on === "model" && hit.tag ? render?.tags[hit.tag - 1] : undefined;
  const loc: DraftLocation = {
    element: hit.element ?? "face",
    point: hit.point.map((v) => Math.round(v * 100) / 100) as DraftLocation["point"],
    tri: hit.tri,
    tag: hit.tag ?? null,
    surface: hit.summary ?? null,
    ...(hit.faces ? { faces: hit.faces } : {}),
    code: site ? { file: site.file, line: site.line, call: site.snippet } : null,
  };
  if (add && draft) {
    if (hit.on !== draft.on) return set({ notesMessage: `This note is on the ${draft.on}: a note is on the model or the target, not both.` });
    set({ draft: { ...draft, locations: [...draft.locations, loc] }, notesMessage: null });
  } else {
    const { renderedFiles, files } = get();
    set({ draft: { on: hit.on, locations: [loc], text: draft?.text ?? "", id: draft?.id ?? nextNoteId(renderedFiles ?? files) }, openNote: null, notesMessage: null });
  }
  // An edge or corner of the model comes with all there is to say; on the target it still wants the code nearest it.
  if (loc.element !== "face" && hit.on === "model") return;
  try {
    await syncModel();
    const { face, nearestTag } = await analysis.call<Described>({ method: "describe", on: hit.on, tri: hit.tri });
    const d = get().draft;
    const i = d ? d.locations.indexOf(loc) : -1;
    if (!d || i < 0) return;
    const near = nearestTag ? get().render?.tags[nearestTag - 1] : undefined;
    const described: DraftLocation = { ...loc, surface: loc.element === "face" ? face.summary : loc.surface, code: loc.code ?? (near ? { file: near.file, line: near.line, call: near.snippet } : null) };
    set({ draft: { ...d, locations: d.locations.map((l, k) => (k === i ? described : l)) } });
  } catch {
    // The description is a courtesy; the note can be pinned without it.
  }
}

export function setDraftText(text: string) {
  const d = get().draft;
  if (d) set({ draft: { ...d, text } });
}

export function removeDraftLocation(index: number) {
  const d = get().draft;
  if (!d) return;
  const locations = d.locations.filter((_, k) => k !== index);
  set({ draft: locations.length ? { ...d, locations } : null });
}

export function cancelDraft() {
  set({ draft: null, notesMessage: null });
}

/** Write the note being drafted into the code, one comment for all its places: on the model above the code of its first place (which is the one line that makes them all, when one does), on the target at the top of the main file. */
export async function pinDraft(): Promise<void> {
  const { draft: d, render, renderedFiles, main } = get();
  if (!d || !d.text.trim() || d.locations.length === 0) return;
  if (!render?.ok || !renderedFiles) return set({ notesMessage: "Render the code first: a note is written next to the code that made the face." });
  const id = nextNoteId(renderedFiles);
  const fields = { kind: "note" as const, id, locations: d.locations.map((l) => ({ element: l.element, at: l.point })), text: d.text };
  let file: string;
  let next: string;
  if (d.on === "model") {
    const tag = d.locations.find((l) => l.tag)?.tag;
    const site = tag ? render.tags[tag - 1] : undefined;
    const call = site ? render.trace?.result.parsed[site.file]?.calls.find((c) => c.nameStart === site.nameStart) : undefined;
    if (!site || !call) return set({ notesMessage: render.traceNote ?? "This face cannot be traced to a line of code, so there is nowhere to write its note." });
    file = site.file;
    next = insertNoteAbove(renderedFiles[file], call, fields).src;
  } else {
    file = main;
    next = insertTargetNote(renderedFiles[file], fields).src;
  }
  const refused = await writeSource(file, renderedFiles[file], next);
  if (refused) return set({ notesMessage: refused });
  set({ draft: null, noteMode: false, notesMessage: null, openNote: id });
}

/** Shift-click with a note's card open: one more place for that note, written into its head. */
async function addNoteLocation(id: number, hit: NoteHit): Promise<void> {
  const found = noteFor(id);
  if (!found) return;
  if ((hit.on === "target") !== found.note.onTarget) return set({ notesMessage: `Note ${id} is on the ${found.note.onTarget ? "target" : "model"}: a note is on the model or the target, not both.` });
  const at = hit.point.map((v) => Math.round(v * 100) / 100) as DraftLocation["point"];
  await editNote(id, (src, n) => setNoteLocations(src, n, [...n.locations, { element: hit.element ?? "face", at }]));
}

/** Take one place away from a note that has several. */
export const removeNoteLocation = (id: number, index: number) => editNote(id, (src, n) => setNoteLocations(src, n, n.locations.filter((_, k) => k !== index)));

/** How a note is shown: a note, a question waiting for an answer, an answered one, or done. */
export function noteKind(n: PlacedNote): "note" | "ask" | "answered" | "done" {
  if (n.kind === "done") return "done";
  if (n.kind === "ask") return n.answer ? "answered" : "ask";
  return "note";
}

function noteFor(id: number): { note: Note; placed: PlacedNote } | null {
  const notes = get().notes;
  const i = notes?.placed.findIndex((p) => p.id === id) ?? -1;
  return notes && i >= 0 ? { note: notes.list[i], placed: notes.placed[i] } : null;
}

async function editNote(id: number, edit: (src: string, note: Note) => string): Promise<void> {
  const found = noteFor(id);
  const src = found && get().renderedFiles?.[found.note.file];
  if (!found || src === undefined || src === null) return;
  set({ notesMessage: await writeSource(found.note.file, src, edit(src, found.note)) });
}

export const markNoteDone = (id: number, done: boolean) => editNote(id, (src, n) => setNoteDone(src, n, done));
export async function deleteNote(id: number): Promise<void> {
  await editNote(id, (src, n) => removeNotes(src, [n]));
  if (!get().notesMessage && get().openNote === id) set({ openNote: null });
}
export const answerNote = (id: number, text: string) => (text.trim() ? editNote(id, (src, n) => insertAnswer(src, n, text)) : Promise.resolve());

/** Take every done note (and the answers to done questions) out of the code. */
export async function clearDoneNotes(): Promise<void> {
  const { notes, renderedFiles } = get();
  if (!notes || !renderedFiles) return;
  const byFile = new Map<string, Note[]>();
  for (const n of notes.list) if (n.kind === "done") byFile.set(n.file, [...(byFile.get(n.file) ?? []), n]);
  for (const [file, list] of byFile) {
    const refused = await writeSource(file, renderedFiles[file], removeNotes(renderedFiles[file], list));
    if (refused) return set({ notesMessage: refused });
  }
}

export function openNoteCard(id: number | null) {
  set({ openNote: id, notesMessage: null, ...(id !== null ? { draft: null } : {}) });
}

/** Open a note's card and frame it: the face under its pin with the pin, or around the pin. */
export function focusNote(id: number) {
  openNoteCard(id);
  const p = noteFor(id)?.placed;
  if (!p) return;
  const pins = notePins(p);
  if (pins.length > 1) {
    const min = [0, 1, 2].map((d) => Math.min(...pins.map((q) => q.pin[d]))) as [number, number, number];
    const max = [0, 1, 2].map((d) => Math.max(...pins.map((q) => q.pin[d]))) as [number, number, number];
    return focusRegion(min, max);
  }
  if (!p.pin) return;
  const face = p.surface && !(p.surface.kind === "freeform" && !p.surface.distinct) ? p.surface : null;
  // An edge: its ends, or the extent of its circle.
  const r = p.edge?.diameter !== undefined ? p.edge.diameter / 2 : 0;
  const box = face ? [face.min, face.max] : p.edge?.center ? [p.edge.center.map((v) => v - r), p.edge.center.map((v) => v + r)] : p.edge ? [p.edge.start.map((v, i) => Math.min(v, p.edge!.end[i])), p.edge.start.map((v, i) => Math.max(v, p.edge!.end[i]))] : null;
  const min = box ? box[0].map((v, i) => Math.min(v, p.pin![i])) : p.pin.map((v) => v - 5);
  const max = box ? box[1].map((v, i) => Math.max(v, p.pin![i])) : p.pin.map((v) => v + 5);
  focusRegion(min as [number, number, number], max as [number, number, number]);
}

/** Show a note's comment in the editor. */
export function revealNote(id: number) {
  const found = noteFor(id);
  if (found) revealLine(found.note.file, found.note.line);
}
