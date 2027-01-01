// Notes in the code: what the person wants changed, and what the agent wants to know, written as comments in the .scad source next to the code they are about, and pinned in 3D on the geometry that code makes. The file is the channel: the browser writes a note above the call that made the face clicked, an agent reads it with its own file tools, and either side can write one by hand.
//
//   // @note 3 at [13.25, 15, 3]: counterbore this for an M4 socket head
//   translate([10, 15, -1]) cylinder(d = 6.5, h = 12);
//   translate([28, 8, 4]) cube([8, 14, 7]); // @note 4: 2 mm deeper
//
// Kinds: @note (the person's request, open), @ask (the agent's question, open until answered), @answer (the person's answer to an @ask, by number), @done (closed: what was asked and what was done). The head before the colon is optional: a number (the one on the pin); `on target` for a note on the target mesh rather than the model, `on edge` or `on corner` for one on an edge or a corner rather than a face (`on target edge` for both); and `at [x, y, z]` (mm) for the spot it was pinned to — which picks the copy when the code below makes several, says which edge or corner, and tells when that code has moved away. One note can be at several places: `at [x, y, z] [x, y, z] corner [x, y, z]`, each of the kind the head says unless it names its own. Without a colon the rest of the comment is the text.
//
// A note on its own line is about the statement right below it: the call (everything it makes, children included) or the module definition. A block comment right in front of a call, on its line, is about that call. A note at the end of a line is about the statement that starts on that line. A note above anything else (an assignment, a closing brace) is about no code and is found by its point, if it has one.

import { lineAt, lineStarts, type Comment } from "./lexer";
import { oneLine } from "./instrument";
import { parseScad, type CallSite, type ModuleDef, type ParsedScad } from "./parse";

export type Vec3 = [number, number, number];
export type NoteKind = "note" | "done" | "ask" | "answer";
/** What on the surface a note is pinned to: a face, an edge where two faces meet, or a corner where three or more do (topology.ts). */
export type NoteElement = "face" | "edge" | "corner";

/** One of the places a note is pinned to. */
export interface NoteLocation {
  element: NoteElement;
  at: Vec3;
}

/** What a note is about in the code. */
export interface NoteOwner {
  kind: "call" | "module";
  name: string;
  /** Offset of the call (its first modifier) or of the `module` keyword. */
  start: number;
  /** Offset of the name: where trace lookups (TraceIndex.tagsAt) start. */
  nameStart: number;
  line: number;
  /** The call's header on one line, or "module name(…)". */
  snippet: string;
  /** The module whose body holds the call, if any. */
  module: string | null;
}

export interface SourceNote {
  kind: NoteKind;
  /** The number written after the kind; null when there is none. */
  id: number | null;
  file: string;
  /** 1-based line the comment starts on. */
  line: number;
  /** The comment's offsets, delimiters included. */
  start: number;
  end: number;
  /** Pinned on the target mesh, not on the model. */
  onTarget: boolean;
  /** What its first place is: a face, an edge or a corner. */
  element: NoteElement;
  /** Its first place, mm. */
  at: Vec3 | null;
  /** Every place it is pinned to, the first one included; empty when it gives none. */
  locations: NoteLocation[];
  text: string;
  owner: NoteOwner | null;
  /** Why it has no owner. */
  unowned?: string;
}

export interface NoteProblem {
  file: string;
  line: number;
  message: string;
}

const KIND = /^[\s*]*@(note|done|ask|answer)\b/;
const POINT = String.raw`(?:(?:edge|corner|face)\s*)?\[[^\]]*\]`;
const HEAD = new RegExp(String.raw`^\s*(\d+)?\s*(?:on\s+(?:(target|model)(?:\s+(edge|corner|face))?|(edge|corner|face)))?\s*(?:at\s*(${POINT}(?:\s*${POINT})*))?\s*$`);

/** The notes written in one file. Comments that are not notes are ignored; notes that cannot be read are problems, not notes. */
export function readNotes(file: string, src: string, parsed: ParsedScad = parseScad(src)): { notes: SourceNote[]; problems: NoteProblem[] } {
  const starts = lineStarts(src);
  const notes: SourceNote[] = [];
  const problems: NoteProblem[] = [];
  for (const c of parsed.comments) {
    const body = commentBody(src, c);
    const kind = KIND.exec(body);
    if (!kind) continue;
    const line = lineAt(starts, c.start);
    const problem = (message: string) => problems.push({ file, line, message });
    const rest = body.slice(kind[0].length);
    const colon = rest.indexOf(":");
    const colonHead = colon >= 0 && !rest.slice(0, colon).includes("\n");
    // Without a colon, a rest that reads as a head ("@done 4") is one, with no text.
    const headText = colonHead ? rest.slice(0, colon) : HEAD.test(rest) && rest.trim() ? rest : null;
    const head = headText !== null ? HEAD.exec(headText) : null;
    // A colon in the text ("make it 2:1") is no head; one that starts like a head but does not read is a mistake worth saying.
    if (headText !== null && !head && /^\s*(\d|on\s|at\s*\[)/.test(headText)) {
      problem(`Cannot read "@${kind[1]}${headText}:" — write it as @${kind[1]} 3 on edge at [x, y, z]: text (the number, "on target", "on edge", "on corner" and "at" are optional).`);
      continue;
    }
    let id: number | null = null, onTarget = false, element: NoteElement = "face", text: string;
    const locations: NoteLocation[] = [];
    if (head) {
      if (head[1]) id = Number(head[1]);
      onTarget = head[2] === "target";
      element = (head[3] ?? head[4] ?? "face") as NoteElement;
      let bad: string | null = null;
      for (const m of (head[5] ?? "").matchAll(/(?:(edge|corner|face)\s*)?\[([^\]]*)\]/g)) {
        const xyz = m[2].split(",").map((v) => (v.trim() ? Number(v) : NaN));
        if (xyz.length !== 3 || xyz.some((v) => !Number.isFinite(v))) bad ??= m[2];
        else locations.push({ element: (m[1] as NoteElement | undefined) ?? element, at: xyz as Vec3 });
      }
      if (bad !== null) {
        problem(`@${kind[1]} at [${bad}] is not a point: write at [x, y, z] in mm.`);
        continue;
      }
      text = colonHead ? cleanText(rest.slice(colon + 1)) : "";
    } else {
      text = cleanText(rest);
    }
    if (!text && kind[1] !== "done") {
      problem(`An empty @${kind[1]}: say what it is about after the colon.`);
      continue;
    }
    const { owner, why } = ownerOf(parsed, src, c, line);
    const first = locations[0];
    notes.push({ kind: kind[1] as NoteKind, id, file, line, start: c.start, end: c.end, onTarget, element: first?.element ?? element, at: first?.at ?? null, locations, text, owner, ...(owner ? {} : { unowned: why }) });
  }
  return { notes, problems };
}

/** A note or a question as the two sides see it: with the number on its pin and, for a question, the person's answer. */
export interface Note extends SourceNote {
  kind: "note" | "done" | "ask";
  /** The number on the pin: the one written, or the next free one for a note written without. */
  pin: number;
  /** The person's answer to a question (@answer with its number). */
  answer?: string;
  /** The @answer comments it came from, for edits that move or remove them with the question. */
  answers?: SourceNote[];
}

/** Every note in a project's files, numbered and with answers joined to their questions. */
export function collectNotes(files: Record<string, string>, parsed: Record<string, ParsedScad> = {}): { notes: Note[]; problems: NoteProblem[] } {
  const all: SourceNote[] = [];
  const problems: NoteProblem[] = [];
  for (const [file, src] of Object.entries(files)) {
    if (!file.toLowerCase().endsWith(".scad")) continue;
    const r = readNotes(file, src, parsed[file] ?? parseScad(src));
    all.push(...r.notes);
    problems.push(...r.problems);
  }
  const main = all.filter((n) => n.kind !== "answer");
  const answers = all.filter((n) => n.kind === "answer");
  const taken = new Map<number, SourceNote[]>();
  for (const n of main) if (n.id !== null) taken.set(n.id, [...(taken.get(n.id) ?? []), n]);
  for (const [id, list] of taken) {
    if (list.length > 1) problems.push({ file: list[1].file, line: list[1].line, message: `Number ${id} is on more than one note (${list.map((n) => `${n.file}:${n.line}`).join(", ")}): give each its own.` });
  }
  let free = Math.max(0, ...taken.keys()) + 1;
  const notes: Note[] = main.map((n) => ({ ...n, kind: n.kind as Note["kind"], pin: n.id ?? free++ }));
  for (const a of answers) {
    // By number, else the nearest question above it in the same file.
    const q = a.id !== null
      ? notes.find((n) => n.id === a.id && n.kind !== "note")
      : notes.filter((n) => n.kind === "ask" && n.file === a.file && n.start < a.start).pop();
    if (!q) {
      problems.push({ file: a.file, line: a.line, message: a.id !== null ? `@answer ${a.id} answers no @ask ${a.id}.` : "@answer without a number and no @ask above it in this file." });
      continue;
    }
    q.answer = q.answer ? `${q.answer}\n${a.text}` : a.text;
    q.answers = [...(q.answers ?? []), a];
  }
  return { notes, problems };
}

/** The comment's text without its delimiters (and without the " * " a block comment's lines often start with). */
function commentBody(src: string, c: Comment): string {
  if (!c.block) return src.slice(c.start + 2, c.end);
  const closed = c.end - c.start >= 4 && src.startsWith("*/", c.end - 2);
  const inner = src.slice(c.start + 2, closed ? c.end - 2 : c.end);
  return inner
    .split("\n")
    .map((l, i) => (i === 0 ? l : l.replace(/^\s*\*(?!\/)\s?/, "")))
    .join("\n");
}

function cleanText(s: string): string {
  return s
    .split("\n")
    .map((l) => l.trim())
    .join("\n")
    .trim();
}

function ownerOf(parsed: ParsedScad, src: string, c: Comment, line: number): { owner: NoteOwner | null; why?: string } {
  // A block comment right in front of a call on the same line is about that call, whatever comes before it ("difference() { /* @note */ cube(1); … }").
  if (c.block && !src.slice(c.end, c.next).includes("\n")) {
    const call = parsed.calls.find((k) => k.start === c.next);
    if (call) return { owner: callOwner(src, call) };
  }
  if (c.afterCode) {
    // The statement that starts on this line: its outermost call, the last one if there are several.
    const onLine = parsed.calls.filter((k) => k.line === line && k.start < c.start && (!k.parent || k.parent.line !== line));
    const call = onLine[onLine.length - 1];
    if (call) return { owner: callOwner(src, call) };
    const mod = parsed.modules.find((m) => m.line === line && m.start < c.start);
    if (mod) return { owner: moduleOwner(src, mod) };
    return { owner: null, why: "it ends a line on which no call or module starts" };
  }
  const call = parsed.calls.find((k) => k.start === c.next);
  if (call) return { owner: callOwner(src, call) };
  const mod = parsed.modules.find((m) => m.start === c.next);
  if (mod) return { owner: moduleOwner(src, mod) };
  if (c.next >= src.length) return { owner: null, why: "nothing follows it in the file" };
  if (src[c.next] === "}") return { owner: null, why: "it is the last thing in its block" };
  return { owner: null, why: "the line below it is not a call or a module" };
}

function callOwner(src: string, call: CallSite): NoteOwner {
  return { kind: "call", name: call.name, start: call.start, nameStart: call.nameStart, line: call.line, snippet: oneLine(src.slice(call.nameStart, call.argsEnd)), module: call.module };
}

function moduleOwner(src: string, mod: ModuleDef): NoteOwner {
  const header = src.slice(mod.start, src.indexOf(")", mod.nameEnd) + 1 || mod.nameEnd);
  return { kind: "module", name: mod.name, start: mod.start, nameStart: mod.nameStart, line: mod.line, snippet: oneLine(header), module: null };
}
