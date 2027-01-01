// Writing notes into the source: a new note next to the code that made the face clicked (or at the top of the file, for a note on the target), the edits the notes list makes — done, reopened, answered, removed — and the agent's: closed with what it did, a question asked at a point. Each takes the source the notes were read from and returns the new source; everything else stays as it was, and a new note reads back (notes.ts) as about the code it was written for.

import type { CallSite } from "./parse";
import { collectNotes, type Note, type NoteElement, type NoteKind, type NoteLocation, type SourceNote, type Vec3 } from "./notes";

export interface NoteFields {
  kind: NoteKind;
  id: number | null;
  onTarget?: boolean;
  /** Face unless said. */
  element?: NoteElement;
  at?: Vec3 | null;
  /** Several places (instead of element and at). */
  locations?: NoteLocation[];
  text: string;
}

/** A note as a comment: `// @note 3 on edge at [x, y, z] [x, y, z]: text`, or a block comment where the text runs over several lines or code follows on the line. The head names the first place's kind; a later place of another kind names its own. `indent` goes in front of a block comment's later lines. */
export function formatNote(n: NoteFields, block = false, indent = ""): string {
  const places = n.locations ?? (n.at ? [{ element: n.element ?? "face", at: n.at }] : []);
  const kindOf = places[0]?.element ?? n.element ?? "face";
  const element = kindOf !== "face" ? kindOf : "";
  const on = n.onTarget ? `on target${element ? ` ${element}` : ""}` : element ? `on ${element}` : "";
  const at = places.length ? `at ${places.map((p) => `${p.element !== kindOf ? `${p.element} ` : ""}[${p.at.map(num).join(", ")}]`).join(" ")}` : "";
  const head = [`@${n.kind}`, n.id !== null ? String(n.id) : "", on, at].filter(Boolean).join(" ");
  const lines = n.text.trim().split(/\r?\n/).map((l) => l.trim());
  const text = lines.join("\n");
  if (!block && lines.length <= 1) return text ? `// ${head}: ${text}` : `// ${head}`;
  // "*/" would end the comment early.
  const body = lines.map((l) => l.replace(/\*\//g, "* /")).join(`\n${indent}   `);
  return text ? `/* ${head}: ${body} */` : `/* ${head} */`;
}

/** The number for a new note: one past every number on a pin or an answer now, so it is not on any pin shown. */
export function nextNoteId(files: Record<string, string>): number {
  const { notes } = collectNotes(files);
  return Math.max(0, ...notes.map((n) => n.pin), ...notes.flatMap((n) => (n.answers ?? []).map((a) => a.id ?? 0))) + 1;
}

/** A new note about `call` (the call that made the face clicked): on its own line above the statement the call belongs to, indented like it — or, when other code comes before that statement on its line, as a block comment right in front of it. Returns the new source and where the comment starts. */
export function insertNoteAbove(src: string, call: CallSite, note: NoteFields): { src: string; start: number } {
  const head = statementHead(src, call);
  const lineStart = src.lastIndexOf("\n", head.start - 1) + 1;
  const before = src.slice(lineStart, head.start);
  if (/^[ \t]*$/.test(before)) {
    const comment = formatNote(note, false, before);
    return { src: src.slice(0, lineStart) + before + comment + "\n" + src.slice(lineStart), start: lineStart + before.length };
  }
  const comment = formatNote(note, true, /^[ \t]*/.exec(before)![0]);
  return { src: src.slice(0, head.start) + comment + " " + src.slice(head.start), start: head.start };
}

/** A new note on the target: at the top of the file, after the target notes already there. A blank line below keeps it from becoming the customizer description of a parameter on the next line. */
export function insertTargetNote(src: string, note: NoteFields): { src: string; start: number } {
  const lines = src.split("\n");
  let i = 0;
  while (i < lines.length && TOP_NOTE.test(lines[i])) i++;
  const start = lines.slice(0, i).reduce((s, l) => s + l.length + 1, 0);
  const comment = formatNote({ ...note, onTarget: true });
  const next = lines[i];
  const gap = next !== undefined && next.trim() !== "" ? "\n" : "";
  return { src: src.slice(0, start) + comment + "\n" + gap + src.slice(start), start };
}

/** A target note, or an answer under one, on a line of its own: the group new target notes join. */
const TOP_NOTE = /^\s*\/\/\s*@(?:(?:note|done|ask)\b[^:\n]*\bon\s+target\b|answer\b)/;

/** The places a note is pinned to, rewritten (one added, one taken away); its number, kind and text stay. */
export function setNoteLocations(src: string, note: SourceNote, locations: NoteLocation[]): string {
  const block = src.startsWith("/*", note.start);
  const lineStart = src.lastIndexOf("\n", note.start - 1) + 1;
  const indent = /^[ \t]*/.exec(src.slice(lineStart))![0];
  const comment = formatNote({ kind: note.kind, id: note.id, onTarget: note.onTarget, locations, text: note.text }, block, indent);
  return src.slice(0, note.start) + comment + src.slice(note.end);
}

/** Mark a note (or a question) done, or open it again as a note. */
export function setNoteDone(src: string, note: SourceNote, done: boolean): string {
  const kw = /@(note|done|ask)\b/.exec(src.slice(note.start, note.end));
  if (!kw) return src;
  const from = note.start + kw.index;
  return src.slice(0, from) + (done ? "@done" : "@note") + src.slice(from + kw[0].length);
}

/** Close a note or a question as done, saying what was done: `// @done 3 at [x, y, z]: <what was asked> — <what was done>`. Its number, places and whether it is on the target stay, and so does where it sits (line or block comment, its indent); a question's answers stay below it. */
export function closeNote(src: string, note: SourceNote, summary: string): string {
  const block = src.startsWith("/*", note.start);
  const lineStart = src.lastIndexOf("\n", note.start - 1) + 1;
  const indent = /^[ \t]*/.exec(src.slice(lineStart))![0];
  const said = summary.trim();
  const text = said ? `${note.text.trim()} — ${said}` : note.text;
  const comment = formatNote({ kind: "done", id: note.id, onTarget: note.onTarget, element: note.element, locations: note.locations.length ? note.locations : undefined, text }, block, indent);
  return src.slice(0, note.start) + comment + src.slice(note.end);
}

/** The person's answer to a question, on the line below it (below the answers it already has), indented like it. */
export function insertAnswer(src: string, ask: Note, text: string): string {
  const last = [ask, ...(ask.answers ?? [])].reduce((a, b) => (b.end > a.end ? b : a));
  let lineEnd = src.indexOf("\n", last.end);
  if (lineEnd < 0) lineEnd = src.length;
  const askLine = src.lastIndexOf("\n", ask.start - 1) + 1;
  const indent = /^[ \t]*/.exec(src.slice(askLine))![0];
  return src.slice(0, lineEnd) + "\n" + indent + formatNote({ kind: "answer", id: ask.id, text }) + src.slice(lineEnd);
}

/** Remove notes — and the answers of the questions among them. A comment alone on its lines takes them with it; one beside code leaves the code as it was. */
export function removeNotes(src: string, list: readonly (SourceNote | Note)[]): string {
  const all = list.flatMap((n) => [n, ...(("answers" in n && n.answers) || [])]);
  const ranges = all.map((n) => removalRange(src, n)).sort((a, b) => b[0] - a[0]);
  let out = src;
  let floor = Infinity;
  for (const [from, to] of ranges) {
    if (to > floor) continue;
    out = out.slice(0, from) + out.slice(to);
    floor = from;
  }
  return out;
}

function removalRange(src: string, n: SourceNote): [number, number] {
  const lineStart = src.lastIndexOf("\n", n.start - 1) + 1;
  let lineEnd = src.indexOf("\n", n.end);
  if (lineEnd < 0) lineEnd = src.length;
  const before = src.slice(lineStart, n.start);
  const after = src.slice(n.end, lineEnd);
  if (!before.trim() && !after.trim()) return [lineStart, Math.min(lineEnd + 1, src.length)];
  if (!after.trim()) {
    let from = n.start;
    while (from > lineStart && (src[from - 1] === " " || src[from - 1] === "\t")) from--;
    return [from, lineEnd];
  }
  let to = n.end;
  while (to < lineEnd && (src[to] === " " || src[to] === "\t")) to++;
  return [n.start, to];
}

/** The statement a call heads on its line: the call itself, or the call it is the only child of when that starts on the same line (the translate() of `translate() cube()`), stopping at a call whose children are a block. */
function statementHead(src: string, call: CallSite): CallSite {
  let head = call;
  while (head.parent && head.parent.line === head.line && !opensBlock(src, head.parent)) head = head.parent;
  return head;
}

function opensBlock(src: string, call: CallSite): boolean {
  return /^(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*\{/.test(src.slice(call.argsEnd, call.end));
}

function num(v: number): string {
  return String(Math.round(v * 100) / 100 + 0);
}
