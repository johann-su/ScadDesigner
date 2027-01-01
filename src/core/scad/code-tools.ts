// The coding side of the agent's tools, as AI coding tools do it: files read with line numbers in pages, with very long lines clipped (a file of embedded points can have lines of hundreds of kilobytes); edits as exact replacements of text the model has read, applied all or none, failing with a message that says how to fix the call; the changed lines shown back; search with line numbers; and the symbols of a file — what a language server's outline, definition and reference lookups give — from the parser the source tags already rely on.

import { lex, lineAt, lineStarts } from "./lexer";
import { parseScad, type ParsedScad } from "./parse";

/** Longest line shown whole; longer ones are clipped. */
export const MAX_LINE_CHARS = 500;

export interface LineView {
  /** Lines as `   12\t<text>`, like `cat -n`. */
  text: string;
  /** First and last line shown, 1-based. */
  from: number;
  to: number;
  total: number;
  /** Lines clipped for length. */
  clipped: number[];
}

/** A page of a file with line numbers. */
export function viewLines(src: string, opts: { offset?: number; limit?: number; maxLineChars?: number } = {}): LineView {
  const lines = splitLines(src);
  const total = lines.length;
  const from = Math.min(Math.max(1, opts.offset ?? 1), Math.max(1, total));
  const to = Math.min(total, from + Math.max(1, opts.limit ?? total) - 1);
  const max = opts.maxLineChars ?? MAX_LINE_CHARS;
  const clipped: number[] = [];
  const out: string[] = [];
  for (let n = from; n <= to; n++) {
    let line = lines[n - 1];
    if (line.length > max) {
      clipped.push(n);
      line = `${line.slice(0, max)} … [${line.length - max} more characters]`;
    }
    out.push(`${String(n).padStart(6)}\t${line}`);
  }
  return { text: out.join("\n"), from, to: total === 0 ? 0 : to, total, clipped };
}

export interface TextEdit {
  oldText: string;
  newText: string;
  /** Replace every occurrence instead of requiring exactly one. */
  replaceAll?: boolean;
}

export class EditError extends Error {}

/** Apply edits in order, each to the result of the one before; all or none. Returns the new text and the lines that changed in it. */
export function applyEdits(src: string, edits: readonly TextEdit[]): { text: string; changed: { from: number; to: number }[]; replacements: number } {
  if (edits.length === 0) throw new EditError("No edits given.");
  let text = src;
  // Changed stretches as offsets into the current text.
  let spans: [number, number][] = [];
  let replacements = 0;
  edits.forEach((e, i) => {
    const which = edits.length > 1 ? `Edit ${i + 1} of ${edits.length}: ` : "";
    if (e.oldText === "") throw new EditError(`${which}old_text is empty. To add code, put a line next to where it goes in old_text and repeat it in new_text with the new code, or write a new file with write_file.`);
    if (e.oldText === e.newText) throw new EditError(`${which}old_text and new_text are the same.`);
    const at = occurrences(text, e.oldText);
    if (at.length === 0) throw new EditError(which + notFound(text, e.oldText));
    if (at.length > 1 && !e.replaceAll) {
      const starts = lineStarts(text);
      throw new EditError(`${which}old_text appears ${at.length} times (lines ${at.map((o) => lineAt(starts, o)).join(", ")}). Add lines around it to make it unique, or set replace_all to change every one.`);
    }
    const delta = e.newText.length - e.oldText.length;
    // From the last occurrence back, so earlier offsets stay valid.
    for (const o of [...at].reverse()) {
      text = text.slice(0, o) + e.newText + text.slice(o + e.oldText.length);
      spans = spans.map(([a, b]) => (a >= o + e.oldText.length ? [a + delta, b + delta] : b > o ? [a, Math.max(b + delta, o + e.newText.length)] : [a, b]));
      spans.push([o, o + e.newText.length]);
      replacements++;
    }
  });
  const starts = lineStarts(text);
  const lines = spans
    .map(([a, b]) => ({ from: lineAt(starts, a), to: lineAt(starts, Math.max(a, b - 1)) }))
    .sort((x, y) => x.from - y.from);
  const changed: { from: number; to: number }[] = [];
  for (const r of lines) {
    const last = changed[changed.length - 1];
    if (last && r.from <= last.to + 1) last.to = Math.max(last.to, r.to);
    else changed.push({ ...r });
  }
  return { text, changed, replacements };
}

/** Why old_text was not found, and how to make the call work. */
function notFound(text: string, oldText: string): string {
  if (/^\s*\d+\t/m.test(oldText)) return "old_text was not found: it carries the line numbers read_file puts in front of each line. Leave them out and copy only the text after the tab.";
  const starts = lineStarts(text);
  // The same text with other whitespace (indentation, line breaks) — the usual near miss.
  const squash = (s: string) => s.replace(/\s+/g, " ").trim();
  const wanted = squash(oldText);
  if (wanted) {
    const lines = splitLines(text);
    const firstWord = wanted.split(" ")[0];
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].includes(firstWord)) continue;
      let joined = "";
      for (let j = i; j < lines.length && joined.length < wanted.length + 2; j++) {
        joined = squash(`${joined} ${lines[j]}`);
        if (joined === wanted || joined.startsWith(wanted)) {
          return `old_text was not found exactly, but the same text with different whitespace is at line${j > i ? `s ${i + 1}–${j + 1}` : ` ${i + 1}`}. Copy it exactly as read_file shows it, indentation included.`;
        }
      }
    }
  }
  const first = oldText.split("\n").find((l) => l.trim())?.trim();
  if (first) {
    const at = occurrences(text, first).map((o) => lineAt(starts, o));
    if (at.length) return `old_text was not found as a whole; its first line is at line ${at.slice(0, 5).join(", ")}. The lines after it differ: read the file again and copy the text exactly.`;
  }
  return "old_text was not found. Read the file again (it may have changed) and copy the text exactly.";
}

function occurrences(text: string, part: string): number[] {
  const out: number[] = [];
  for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + part.length)) out.push(i);
  return out;
}

/** The lines around changed stretches, numbered, gaps marked: what an edit shows back. */
export function snippet(src: string, ranges: readonly { from: number; to: number }[], context = 3, maxLines = 80): string {
  const lines = splitLines(src);
  const shown: string[] = [];
  let last = 0;
  let count = 0;
  for (const r of ranges) {
    const a = Math.max(1, r.from - context);
    const b = Math.min(lines.length, r.to + context);
    if (a > last + 1 && last > 0) shown.push("   ...");
    for (let n = Math.max(a, last + 1); n <= b; n++) {
      if (count++ >= maxLines) {
        shown.push(`   ... (${lines.length - n + 1} more lines; read_file shows them)`);
        return shown.join("\n");
      }
      const line = lines[n - 1];
      shown.push(`${String(n).padStart(6)}\t${line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)} … [${line.length - MAX_LINE_CHARS} more characters]` : line}`);
    }
    last = b;
  }
  return shown.join("\n");
}

export interface SearchHit {
  file: string;
  line: number;
  /** The line, clipped around the match when long. */
  text: string;
}

/** Lines matching a pattern (plain text, or a regular expression), file by file. */
export function searchFiles(files: Record<string, string>, pattern: string, opts: { regex?: boolean; ignoreCase?: boolean; maxHits?: number } = {}): { hits: SearchHit[]; total: number } {
  let re: RegExp;
  try {
    re = new RegExp(opts.regex ? pattern : pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), opts.ignoreCase ? "i" : "");
  } catch (err) {
    throw new EditError(`Bad regular expression: ${(err as Error).message}`);
  }
  const max = opts.maxHits ?? 100;
  const hits: SearchHit[] = [];
  let total = 0;
  for (const file of Object.keys(files).sort()) {
    splitLines(files[file]).forEach((line, i) => {
      const m = re.exec(line);
      if (!m) return;
      total++;
      if (hits.length >= max) return;
      const text = line.length <= 200 ? line : `${m.index > 80 ? "…" : ""}${line.slice(Math.max(0, m.index - 80), m.index + m[0].length + 80)}${m.index + m[0].length + 80 < line.length ? "…" : ""}`;
      hits.push({ file, line: i + 1, text });
    });
  }
  return { hits, total };
}

export interface OutlineEntry {
  kind: "include" | "use" | "group" | "variable" | "function" | "module" | "geometry";
  line: number;
  endLine?: number;
  /** name(params) for a module or function, name = value for a variable, the call for geometry. */
  text: string;
  /** The module a variable is assigned in. */
  inModule?: string;
}

/** What a file defines and makes, in order: includes, customizer groups, variables, functions, modules with their parameters, and the statements at file level that make geometry. */
export function outline(src: string, parsed: ParsedScad = parseScad(src)): OutlineEntry[] {
  const starts = lineStarts(src);
  const line = (o: number) => lineAt(starts, o);
  const flat = (s: string, max = 90) => {
    const one = s.replace(/\s+/g, " ").trim();
    return one.length > max ? `${one.slice(0, max)}…` : one;
  };
  const out: OutlineEntry[] = [];
  for (const inc of parsed.includes) out.push({ kind: inc.kind, line: inc.line, text: `${inc.kind} <${inc.path}>` });
  for (const c of parsed.comments) {
    const g = c.block ? /^\/\*\s*\[([^\]]+)\]\s*\*\/$/.exec(src.slice(c.start, c.end)) : null;
    if (g) out.push({ kind: "group", line: line(c.start), text: `[${g[1].trim()}]` });
  }
  for (const a of parsed.assignments) {
    if (a.inCall) continue;
    const value = src.slice(a.valueStart, a.end).replace(/;\s*$/, "");
    out.push({ kind: "variable", line: a.line, text: `${a.name} = ${flat(value, 60)}`, ...(a.module ? { inModule: a.module } : {}) });
  }
  const span = (from: number, start: number, end: number) => {
    const to = line(Math.max(start, end - 1));
    return to > from ? { endLine: to } : {};
  };
  for (const f of parsed.functions) out.push({ kind: "function", line: f.line, ...span(f.line, f.start, f.end), text: `${src.slice(f.nameStart, f.paramsStart)}${flat(src.slice(f.paramsStart, f.paramsEnd))}` });
  for (const m of parsed.modules) out.push({ kind: "module", line: m.line, ...span(m.line, m.start, m.end), text: `${m.name}${flat(src.slice(m.paramsStart, m.paramsEnd))}` });
  for (const c of parsed.topCalls) {
    const head = flat(src.slice(c.start, c.argsEnd), 70);
    const kids = c.children.length ? ` { ${c.children.slice(0, 4).map((k) => k.name).join(", ")}${c.children.length > 4 ? ", …" : ""} }` : "";
    out.push({ kind: "geometry", line: c.line, ...(c.endLine > c.line ? { endLine: c.endLine } : {}), text: head + kids });
  }
  return out.sort((a, b) => a.line - b.line || order(a.kind) - order(b.kind));
}

const order = (k: OutlineEntry["kind"]) => ["group", "include", "use", "variable", "function", "module", "geometry"].indexOf(k);

export interface SymbolPlace {
  file: string;
  line: number;
  text: string;
}

/** Where a module, function or variable is defined and where it is used, across the files: identifiers only, so comments and strings don't count. Scopes are not resolved — a name defined in two places, or shadowed by a parameter, is listed everywhere it appears. */
export function findSymbol(files: Record<string, string>, name: string, parsed: Record<string, ParsedScad> = {}): { definitions: (SymbolPlace & { kind: "module" | "function" | "variable" })[]; references: (SymbolPlace & { kind: "call" | "use" })[] } {
  const definitions: (SymbolPlace & { kind: "module" | "function" | "variable" })[] = [];
  const references: (SymbolPlace & { kind: "call" | "use" })[] = [];
  for (const file of Object.keys(files).sort()) {
    const src = files[file];
    const p = parsed[file] ?? parseScad(src);
    const lines = splitLines(src);
    const show = (n: number) => {
      const l = lines[n - 1].trim();
      return l.length > 160 ? `${l.slice(0, 160)}…` : l;
    };
    const defined = new Set<number>();
    for (const m of p.modules) if (m.name === name) (definitions.push({ file, line: m.line, kind: "module", text: show(m.line) }), defined.add(m.nameStart));
    for (const f of p.functions) if (f.name === name) (definitions.push({ file, line: f.line, kind: "function", text: show(f.line) }), defined.add(f.nameStart));
    for (const a of p.assignments) if (a.name === name) (definitions.push({ file, line: a.line, kind: "variable", text: show(a.line) }), defined.add(a.nameStart));
    const { tokens } = lex(src);
    const starts = lineStarts(src);
    tokens.forEach((t, i) => {
      if (t.type !== "ident" || t.value !== name || defined.has(t.start)) return;
      const next = tokens[i + 1];
      const n = lineAt(starts, t.start);
      references.push({ file, line: n, kind: next && next.type === "punct" && next.value === "(" ? "call" : "use", text: show(n) });
    });
  }
  return { definitions, references };
}

function splitLines(src: string): string[] {
  const lines = src.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
}

/** The source with only the top-level statement starting on `line` rendered: OpenSCAD's root modifier `!` in front of it, which keeps its own transforms — an assembly's part, in place. Null when no top-level statement starts there; topStatements lists the ones there are. */
export function isolateStatement(src: string, line: number, parsed: ParsedScad = parseScad(src)): { src: string; snippet: string } | null {
  const call = parsed.topCalls.find((c) => c.line === line);
  if (!call) return null;
  return { src: `${src.slice(0, call.start)}!${src.slice(call.start)}`, snippet: describeCall(src, call) };
}

/** The top-level statements a file makes geometry with: the parts isolateStatement can pick. */
export function topStatements(src: string, parsed: ParsedScad = parseScad(src)): { line: number; snippet: string }[] {
  return parsed.topCalls.map((c) => ({ line: c.line, snippet: describeCall(src, c) }));
}

/** A statement's head on one line, with the comment on the line above it when there is one ("union() — Leaf A: knuckles…"): the name a part usually has. */
function describeCall(src: string, call: { start: number; argsEnd: number; line: number }): string {
  const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);
  const head = clip(src.slice(call.start, call.argsEnd).replace(/\s+/g, " ").trim(), 70);
  const above = src.split("\n")[call.line - 2]?.match(/^\s*\/\/\s*(.+?)\s*$/)?.[1];
  return above ? `${head} — ${clip(above, 60)}` : head;
}
