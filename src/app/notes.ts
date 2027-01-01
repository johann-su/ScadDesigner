// Notes in the browser: read from the rendered sources after every render, placed on it by the analysis worker (the same placement the MCP tools use), pinned in the viewport, and written back into the code — a new note above the line that made the face clicked (or at the top, for one on the target), done, reopened, answered, removed. The code is where notes live: an agent reads them there, and edits to a linked file reach it at once.

import { useApp, type NoteDraft } from "./store";
import { analysis, syncModel } from "./analysis-client";
import { focusRegion, revealLine, writeSource } from "./actions";
import type { Described, SnapData } from "./analysis.worker";
import type { NoteHit } from "./viewer/scene";
import { collectNotes, type Note } from "@/core/scad/notes";
import { insertAnswer, insertNoteAbove, insertTargetNote, nextNoteId, removeNotes, setNoteDone } from "@/core/scad/note-edit";
import type { PlacedNote } from "@/core/analysis/place-notes";

const set = useApp.setState;
const get = useApp.getState;

let placing = 0;

/** Read the notes from the last render's sources and place them on it. */
export async function refreshNotes(): Promise<void> {
  const { render, renderedFiles, renderSeq } = get();
  const seq = ++placing;
  if (!render || !renderedFiles) return set({ notes: null });
  const { notes, problems } = collectNotes(renderedFiles, render.trace?.result.parsed);
  if (notes.length === 0) return set({ notes: problems.length ? { list: [], placed: [], problems, renderSeq } : null });
  const items = notes.map((note) => ({ note, ownerTags: note.owner && render.trace ? render.trace.tagsAt(note.file, note.owner.nameStart) : null }));
  try {
    await syncModel();
    const placed = await analysis.call<PlacedNote[]>({ method: "placeNotes", items, sites: render.tags, noModel: render.ok ? undefined : "the render failed", traceNote: render.traceNote });
    if (seq !== placing) return;
    set({ notes: { list: notes, placed, problems, renderSeq } });
  } catch (err) {
    if (seq === placing) set({ notesMessage: `Could not place the notes: ${(err as Error).message}` });
  }
}

let snapFor: { render: unknown; target: unknown } | null = null;

/** The edges and corners of the model and the target, for note mode to snap to — fetched when note mode is on, once per render and target. */
async function loadSnap(): Promise<void> {
  const { render, target, noteMode } = get();
  if (!noteMode || (snapFor && snapFor.render === render && snapFor.target === target)) return;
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
  if (s.noteMode && (!prev.noteMode || s.render !== prev.render || s.target !== prev.target)) void loadSnap();
});

export function setNoteMode(on: boolean) {
  set({ noteMode: on, ...(on ? { openNote: null } : { draft: null }), notesMessage: null });
}

/** A click in note mode: start a note there (or move the one being written, keeping its text), and — on a face — ask the worker what face it is. An edge or a corner comes described from the snap. */
export async function startDraft(hit: NoteHit): Promise<void> {
  const { render, draft } = get();
  const site = hit.on === "model" && hit.tag ? render?.tags[hit.tag - 1] : undefined;
  const point = hit.point.map((v) => Math.round(v * 100) / 100) as NoteDraft["point"];
  const element = hit.element ?? "face";
  set({
    draft: {
      on: hit.on,
      element,
      point,
      tri: hit.tri,
      tag: hit.tag ?? null,
      surface: hit.summary ?? null,
      ...(hit.faces ? { faces: hit.faces } : {}),
      code: site ? { file: site.file, line: site.line, call: site.snippet } : null,
      text: draft?.text ?? "",
    },
    openNote: null,
    notesMessage: null,
  });
  // An edge or corner of the model comes with all there is to say; on the target it still wants the code nearest it.
  if (element !== "face" && hit.on === "model") return;
  try {
    await syncModel();
    const { face, nearestTag } = await analysis.call<Described>({ method: "describe", on: hit.on, tri: hit.tri });
    const d = get().draft;
    if (!d || d.tri !== hit.tri || d.on !== hit.on) return;
    const near = nearestTag ? get().render?.tags[nearestTag - 1] : undefined;
    // An edge or corner on the target keeps its own words; it only wants the code nearest it.
    set({ draft: { ...d, surface: d.element === "face" ? face.summary : d.surface, code: d.code ?? (near ? { file: near.file, line: near.line, call: near.snippet } : null) } });
  } catch {
    // The description is a courtesy; the note can be pinned without it.
  }
}

export function setDraftText(text: string) {
  const d = get().draft;
  if (d) set({ draft: { ...d, text } });
}

export function cancelDraft() {
  set({ draft: null, notesMessage: null });
}

/** Write the note being drafted into the code: above the line that made the face on the model, at the top of the main file on the target. */
export async function pinDraft(): Promise<void> {
  const { draft: d, render, renderedFiles, main } = get();
  if (!d || !d.text.trim()) return;
  if (!render?.ok || !renderedFiles) return set({ notesMessage: "Render the code first: a note is written next to the code that made the face." });
  const id = nextNoteId(renderedFiles);
  let file: string;
  let next: string;
  if (d.on === "model") {
    const site = d.tag ? render.tags[d.tag - 1] : undefined;
    const call = site ? render.trace?.result.parsed[site.file]?.calls.find((c) => c.nameStart === site.nameStart) : undefined;
    if (!site || !call) return set({ notesMessage: render.traceNote ?? "This face cannot be traced to a line of code, so there is nowhere to write its note." });
    file = site.file;
    next = insertNoteAbove(renderedFiles[file], call, { kind: "note", id, element: d.element, at: d.point, text: d.text }).src;
  } else {
    file = main;
    next = insertTargetNote(renderedFiles[file], { kind: "note", id, element: d.element, at: d.point, text: d.text }).src;
  }
  const refused = await writeSource(file, renderedFiles[file], next);
  if (refused) return set({ notesMessage: refused });
  set({ draft: null, noteMode: false, notesMessage: null, openNote: id });
}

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
  if (!p?.pin) return;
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
