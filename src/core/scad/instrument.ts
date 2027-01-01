// Source tagging: rewrite a project so every piece of rendered geometry carries the identity of the call that produced it. Each geometry-producing call site is wrapped in `color([r, g, b])` where the 24-bit colour *is* the tag; OpenSCAD (Manifold backend) keeps per-triangle colours through booleans and writes them into the 3MF as base materials, so reading the triangle colours back gives triangle → call site. Verified against OpenSCAD 2026.10/2026.11:
//
// - Colours survive difference/union/intersection per triangle: the wall of a hole carries the colour of the cylinder that cut it.
// - The OUTERMOST color() wins. So the user's own color() calls are neutralised (renamed to `union`), and calls nested inside a tagged call are not tagged — they would be overridden anyway.
// - Colours on the children of linear_extrude, rotate_extrude, hull or minkowski are lost; the result is uncoloured. So those operators are tagged themselves ("generators"), never their 2D or 3D children.
//
// Calls to modules defined in the project are transparent: the tags go on the primitives inside their bodies (call-site granularity — a module used twice puts the same tags on both copies). Calls to anything else that isn't a known builtin are assumed to be library modules (BOSL2's cuboid(), say) and are tagged at the call, since their bodies live outside the project.
//
// The rewrite never adds or removes a newline, so OpenSCAD's line numbers in errors and warnings still match the user's source.

import { parseScad, type CallSite, type ParsedScad } from "./parse";
import { lineAt, lineStarts } from "./lexer";

export type TagKind = "primitive" | "generator" | "library";

export interface SourceTag {
  /** 1-based; the 24-bit colour value OpenSCAD writes for this call. */
  tag: number;
  file: string;
  name: string;
  kind: TagKind;
  start: number;
  end: number;
  nameStart: number;
  nameEnd: number;
  line: number;
  endLine: number;
  /** Name of the module whose body holds the call, if any. */
  module: string | null;
  /** The call's header — name and arguments — for lists and tool output. */
  snippet: string;
}

export interface InstrumentResult {
  /** Rewritten sources, keyed like the input; files that could not be parsed are passed through unchanged. */
  files: Record<string, string>;
  tags: SourceTag[];
  parsed: Record<string, ParsedScad>;
  /** Files left untagged because they did not parse; their geometry renders but cannot be traced. */
  skipped: string[];
  /** Tag per call site, by file and call index (0 = the call carries no tag of its own). */
  callTags: Record<string, Int32Array>;
}

const PRIMITIVES_3D = new Set(["cube", "sphere", "cylinder", "polyhedron", "import", "surface"]);
const GENERATORS = new Set(["linear_extrude", "rotate_extrude", "hull", "minkowski", "roof"]);
// Builtins that never make a surface of their own: transforms, booleans, control flow and 2D-only operations (whose output only reaches 3D through a generator, which carries the tag).
const TRANSPARENT = new Set([
  "translate", "rotate", "scale", "mirror", "multmatrix", "resize", "union", "difference", "intersection", "render",
  "group", "children", "for", "intersection_for", "let", "echo", "assert", "color", "offset", "projection", "fill",
  "square", "circle", "polygon", "text", "parent_module",
]);

/** The highest usable tag: OpenSCAD's default material colour (#F9D72C) must never be mistaken for one. */
export const MAX_TAG = 0xf9d72b;

export function classifyCall(name: string, userModules: ReadonlySet<string>): TagKind | "transparent" {
  if (userModules.has(name)) return "transparent";
  if (PRIMITIVES_3D.has(name)) return "primitive";
  if (GENERATORS.has(name)) return "generator";
  if (TRANSPARENT.has(name)) return "transparent";
  return "library";
}

/** The `color([r, g, b])` expression for a tag. Each channel is (byte + 0.25) / 255, so it lands on the byte whether OpenSCAD truncates or rounds when it writes the 8-bit colour. */
export function tagColorExpr(tag: number): string {
  const ch = (byte: number) => ((byte + 0.25) / 255).toFixed(9);
  return `color([${ch((tag >> 16) & 255)}, ${ch((tag >> 8) & 255)}, ${ch(tag & 255)}])`;
}

/** The tag a 24-bit RGB triangle colour stands for, or 0 when it is out of range. */
export function tagFromRgb(rgb: number, tagCount: number): number {
  return rgb >= 1 && rgb <= tagCount ? rgb : 0;
}

export function instrument(files: Record<string, string>): InstrumentResult {
  const parsed: Record<string, ParsedScad> = {};
  for (const [path, src] of Object.entries(files)) parsed[path] = parseScad(src);

  const userModules = new Set<string>();
  for (const p of Object.values(parsed)) for (const m of p.modules) userModules.add(m.name);

  const out: Record<string, string> = {};
  const tags: SourceTag[] = [];
  const skipped: string[] = [];
  const callTags: Record<string, Int32Array> = {};

  for (const [path, src] of Object.entries(files)) {
    const p = parsed[path];
    callTags[path] = new Int32Array(p.calls.length);
    if (p.errors.length > 0) {
      out[path] = src;
      skipped.push(path);
      continue;
    }
    const starts = lineStarts(src);
    const edits: { at: number; end: number; text: string }[] = [];

    const visit = (call: CallSite, insideTagged: boolean) => {
      const kind = classifyCall(call.name, userModules);
      if (call.name === "color" && !userModules.has("color")) {
        // Neutralise: `color("red", 0.5)` → `union(          )`, newlines kept.
        edits.push({ at: call.nameStart, end: call.nameEnd, text: "union" });
        const inner = src.slice(call.argsStart + 1, call.argsEnd - 1).replace(/[^\n]/g, " ");
        edits.push({ at: call.argsStart + 1, end: call.argsEnd - 1, text: inner });
      }
      let tagged = insideTagged;
      if (!insideTagged && kind !== "transparent" && tags.length < MAX_TAG) {
        const tag = tags.length + 1;
        tags.push({
          tag,
          file: path,
          name: call.name,
          kind,
          start: call.start,
          end: call.end,
          nameStart: call.nameStart,
          nameEnd: call.nameEnd,
          line: call.line,
          endLine: lineAt(starts, Math.max(call.start, call.end - 1)),
          module: call.module,
          snippet: oneLine(src.slice(call.nameStart, call.argsEnd)),
        });
        callTags[path][call.index] = tag;
        edits.push({ at: call.nameStart, end: call.nameStart, text: `${tagColorExpr(tag)} ` });
        tagged = true;
      }
      for (const child of call.children) visit(child, tagged);
    };

    for (const call of p.topCalls) visit(call, false);
    for (const m of p.modules) for (const call of m.calls) visit(call, false);

    edits.sort((a, b) => b.at - a.at || b.end - a.end);
    let text = src;
    for (const e of edits) text = text.slice(0, e.at) + e.text + text.slice(e.end);
    out[path] = text;
  }

  return { files: out, tags, parsed, skipped, callTags };
}

/** A call header on one line, cut at 120 characters: how tags and notes show code. */
export function oneLine(s: string): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > 120 ? `${flat.slice(0, 117)}...` : flat;
}
