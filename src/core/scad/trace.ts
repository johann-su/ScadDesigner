// Code ↔ geometry lookups over an instrumented project: which tags (and so which triangles) a place in the source produces, and which source a tag came from.
//
// A cursor on a tagged call maps to that call's tag; inside a tagged call's children (the circle() under a linear_extrude) it maps to the tagged ancestor, since that is what carries the colour. A cursor on a transparent call — translate(), or a call to the project's own module — maps to everything it produces: the tags lexically inside it plus, for a module call, every tag reachable through that module's body. That over-approximates when a module is used more than once (call-site granularity), which is the documented limit of colour tagging.

import { callAt, moduleAt, type CallSite } from "./parse";
import type { InstrumentResult, SourceTag } from "./instrument";

export class TraceIndex {
  private readonly moduleTagsCache = new Map<string, Set<number>>();
  private readonly modules = new Map<string, { file: string; calls: CallSite[] }>();

  constructor(readonly result: InstrumentResult) {
    for (const [file, parsed] of Object.entries(result.parsed)) {
      for (const m of parsed.modules) this.modules.set(m.name, { file, calls: m.calls });
    }
  }

  get tags(): SourceTag[] {
    return this.result.tags;
  }

  site(tag: number): SourceTag | undefined {
    return this.result.tags[tag - 1];
  }

  /** Tags produced by the source at `offset` in `file`. */
  tagsAt(file: string, offset: number): number[] {
    const parsed = this.result.parsed[file];
    if (!parsed) return [];
    const call = callAt(parsed, offset);
    if (call) return [...this.tagsOfCall(file, call)].sort((a, b) => a - b);
    const mod = moduleAt(parsed, offset);
    if (mod) return [...this.moduleTags(mod.name)].sort((a, b) => a - b);
    return [];
  }

  /** Tags produced by the source on a 1-based line: the union over every call that starts on it, or else whatever the line's first character sits in. */
  tagsOnLine(file: string, line: number, lineStart: number): number[] {
    const parsed = this.result.parsed[file];
    if (!parsed) return [];
    const out = new Set<number>();
    for (const call of parsed.calls) if (call.line === line) for (const t of this.tagsOfCall(file, call)) out.add(t);
    if (out.size === 0) for (const t of this.tagsAt(file, lineStart)) out.add(t);
    return [...out].sort((a, b) => a - b);
  }

  private tagsOfCall(file: string, call: CallSite): Set<number> {
    const own = this.result.callTags[file]?.[call.index] ?? 0;
    if (own) return new Set([own]);
    for (let p = call.parent; p; p = p.parent) {
      const t = this.result.callTags[file]?.[p.index] ?? 0;
      if (t) return new Set([t]);
    }
    const out = new Set<number>();
    this.collect(file, call, out, new Set());
    return out;
  }

  private collect(file: string, call: CallSite, out: Set<number>, seen: Set<string>): void {
    const own = this.result.callTags[file]?.[call.index] ?? 0;
    if (own) {
      out.add(own);
      return;
    }
    if (this.modules.has(call.name)) for (const t of this.moduleTags(call.name, seen)) out.add(t);
    for (const child of call.children) this.collect(file, child, out, seen);
  }

  private moduleTags(name: string, seen: Set<string> = new Set()): Set<number> {
    const cached = this.moduleTagsCache.get(name);
    if (cached) return cached;
    const def = this.modules.get(name);
    const out = new Set<number>();
    if (!def || seen.has(name)) return out;
    // Only a walk that started here is complete; one cut short by recursion back into an outer module is not cached.
    const outermost = seen.size === 0;
    seen.add(name);
    for (const call of def.calls) this.collect(def.file, call, out, seen);
    seen.delete(name);
    if (outermost) this.moduleTagsCache.set(name, out);
    return out;
  }
}
