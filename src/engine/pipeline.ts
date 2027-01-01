// Render a project through any engine and come back with geometry that knows where it came from: instrument the sources (instrument.ts), run OpenSCAD to a 3MF, read the per-triangle colours back as source tags. Shared by the browser and the Node tools, so both see exactly the same results.

import { instrument, tagFromRgb, type InstrumentResult, type SourceTag } from "@/core/scad/instrument";
import { parseLog, type Diagnostic } from "@/core/scad/log";
import { parseScad } from "@/core/scad/parse";
import { TraceIndex } from "@/core/scad/trace";
import type { Mesh } from "@/core/mesh/mesh";
import { parse3mf } from "@/core/mesh/threemf";
import type { Engine } from "./types";

export interface Project {
  /** .scad sources by relative path. */
  files: Record<string, string>;
  /** Path of the file to render. */
  main: string;
  /** Other files the sources may import() (meshes, SVGs), by relative path. */
  assets?: Record<string, Uint8Array>;
}

export type ParamValue = string | number | boolean | number[];

export interface RenderOptions {
  /** Tag the geometry with its source (default true). */
  trace?: boolean;
  /** Customizer values, applied through a parameter file — never spliced into the command line. */
  parameters?: Record<string, ParamValue>;
  signal?: AbortSignal;
}

export interface RenderOutput {
  ok: boolean;
  /** The rendered solid; triColors hold the raw 3MF colours. */
  mesh: Mesh | null;
  /** Source tag per triangle (0 = untraced). */
  triTags: Uint32Array | null;
  tags: SourceTag[];
  trace: TraceIndex | null;
  diagnostics: Diagnostic[];
  echo: string[];
  log: string;
  ms: number;
  /** Why some or all of the geometry cannot be traced, when it can't. */
  traceNote?: string;
}

const OUTPUT = "out.3mf";
const PARAMS = "params.json";

/** The working-directory prefix engines print in front of paths ("/work/main.scad"); stripped to get back project paths. */
export function projectPathFor(files: Record<string, string>): (printed: string) => string | undefined {
  return (printed) => {
    const clean = printed.replace(/^\.\//, "");
    if (clean in files) return clean;
    const hit = Object.keys(files).find((f) => clean.endsWith(`/${f}`));
    return hit;
  };
}

export async function renderProject(engine: Engine, project: Project, opts: RenderOptions = {}): Promise<RenderOutput> {
  const traceOn = opts.trace !== false;
  const inst: InstrumentResult | null = traceOn ? instrument(project.files) : null;
  const sources = inst ? inst.files : project.files;

  const args = [project.main, "-o", OUTPUT, "--backend=Manifold"];
  const files: Record<string, string | Uint8Array> = { ...project.assets, ...sources };
  if (opts.parameters && Object.keys(opts.parameters).length > 0) {
    files[PARAMS] = parameterSetJson(opts.parameters);
    args.push("-p", PARAMS, "-P", "set");
  }

  const libraries = librariesUsed(project, inst);
  const result = await engine.run({ files, args, outputs: [OUTPUT], ...(libraries.length ? { libraries } : {}) }, opts.signal);
  const { diagnostics: raw, echo } = parseLog(result.log, projectPathFor(project.files));
  const diagnostics = missingFilesAreErrors(raw);
  const bytes = result.outputs[OUTPUT];
  const base = { diagnostics, echo, log: result.log, ms: result.ms, tags: inst?.tags ?? [], trace: null };

  if (result.exitCode !== 0 || !bytes || bytes.length === 0) {
    if (!diagnostics.some((d) => d.severity === "error")) {
      diagnostics.push({ severity: "error", message: `OpenSCAD exited with code ${result.exitCode} and wrote no geometry` });
    }
    return { ...base, ok: false, mesh: null, triTags: null };
  }

  let mesh: Mesh;
  try {
    mesh = parse3mf(bytes);
  } catch (err) {
    diagnostics.push({ severity: "error", message: `Could not read OpenSCAD's 3MF: ${(err as Error).message}` });
    return { ...base, ok: false, mesh: null, triTags: null };
  }

  const triCount = mesh.indices.length / 3;
  const triTags = new Uint32Array(triCount);
  let untraced = 0;
  if (inst) {
    for (let i = 0; i < triCount; i++) {
      const tag = tagFromRgb(mesh.triColors?.[i] ?? -1, inst.tags.length);
      triTags[i] = tag;
      if (!tag) untraced++;
    }
  }

  let traceNote: string | undefined;
  if (!inst) traceNote = "Tracing is off.";
  else if (inst.skipped.length > 0) traceNote = `Not traced (could not parse): ${inst.skipped.join(", ")}.`;
  else if (untraced > 0) traceNote = `${untraced} of ${triCount} triangles carry no source tag.`;

  return {
    ...base,
    ok: true,
    mesh,
    triTags,
    trace: inst ? new TraceIndex(inst) : null,
    ...(traceNote ? { traceNote } : {}),
  };
}

/** Parse the project with OpenSCAD alone, without making geometry (an AST export): syntax errors and the warnings evaluating the file gives, with their lines, in a tenth of a second even for a large file — what to show after an edit, before the render. */
export async function checkProject(engine: Engine, project: Project, signal?: AbortSignal): Promise<{ ok: boolean; diagnostics: Diagnostic[]; ms: number }> {
  const libraries = librariesUsed(project, null);
  const result = await engine.run({ files: { ...project.assets, ...project.files }, args: [project.main, "-o", "out.ast"], outputs: ["out.ast"], ...(libraries.length ? { libraries } : {}) }, signal);
  const diagnostics = missingFilesAreErrors(parseLog(result.log, projectPathFor(project.files)).diagnostics);
  const ok = result.exitCode === 0 && !diagnostics.some((d) => d.severity === "error");
  if (!ok && !diagnostics.some((d) => d.severity === "error")) diagnostics.push({ severity: "error", message: `OpenSCAD exited with code ${result.exitCode}` });
  // "Can't parse file" only repeats the parser error before it.
  return { ok, diagnostics: diagnostics.filter((d) => !/^Can't parse file/.test(d.message)), ms: result.ms };
}

/** Libraries the engines bundle (public/libraries). */
const BUNDLED = new Set(["BOSL2"]);

/** OpenSCAD only warns about an include or use it can't find, and renders the rest: everything the missing file would have made is silently gone. That is an error for whoever reads the result, so it is reported as one, saying why. */
export function missingFilesAreErrors(diagnostics: Diagnostic[]): Diagnostic[] {
  return diagnostics.map((d) => {
    const m = /^Can't (?:find include file|open library) '([^']+)'/.exec(d.message);
    if (!m) return d;
    const lib = m[1].split("/")[0];
    const why = BUNDLED.has(lib)
      ? `${lib} isn't available to this engine (npm run fetch:openscad fetches the bundled copy), so nothing it defines exists and what it would make is missing.`
      : `It is not in the project folder and not installed for this OpenSCAD, so nothing it defines exists and what it would make is missing.`;
    return { ...d, severity: "error", message: `${d.message.replace(/\.$/, "")}. ${why}` };
  });
}

/** Top-level folders of include/use paths that are not project files — the libraries a render needs ("BOSL2" for <BOSL2/std.scad>). */
export function librariesUsed(project: Project, inst: InstrumentResult | null): string[] {
  const parsed = inst?.parsed ?? Object.fromEntries(Object.entries(project.files).map(([p, s]) => [p, parseScad(s)]));
  const names = new Set<string>();
  for (const [file, p] of Object.entries(parsed)) {
    const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/") + 1) : "";
    for (const inc of p.includes) {
      if (`${dir}${inc.path}` in project.files || inc.path in project.files) continue;
      const first = inc.path.split("/")[0];
      if (first && first !== inc.path) names.add(first);
    }
  }
  return [...names].sort();
}

/** OpenSCAD's customizer parameter-set file with one set named "set". */
export function parameterSetJson(parameters: Record<string, ParamValue>): string {
  const set: Record<string, string> = {};
  for (const [name, value] of Object.entries(parameters)) {
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) throw new Error(`invalid parameter name: ${name}`);
    // The parameter file stores every value as a string in OpenSCAD syntax.
    set[name] = typeof value === "string" ? value : JSON.stringify(value);
  }
  return JSON.stringify({ parameterSets: { set }, fileFormatVersion: "1" });
}

export interface CustomizerParam {
  name: string;
  type: "number" | "string" | "boolean" | "vector";
  initial: ParamValue;
  caption?: string;
  group?: string;
  min?: number;
  max?: number;
  step?: number;
  options?: { name: string; value: ParamValue }[];
}

/** The customizer parameters OpenSCAD itself reads from the main file (`-o x.param`), so the panel always agrees with OpenSCAD's own customizer. */
export async function customizerParams(engine: Engine, project: Project, signal?: AbortSignal): Promise<CustomizerParam[]> {
  const libraries = librariesUsed(project, null);
  const result = await engine.run(
    { files: { ...project.files }, args: [project.main, "-o", "out.param"], outputs: ["out.param"], ...(libraries.length ? { libraries } : {}) },
    signal,
  );
  const bytes = result.outputs["out.param"];
  if (!bytes) return [];
  try {
    const json = JSON.parse(new TextDecoder().decode(bytes)) as { parameters?: CustomizerParam[] };
    return json.parameters ?? [];
  } catch {
    return [];
  }
}
