// The workspace as an agent sees it: a target mesh, the latest render with its source tags, and the measurements between them — as plain JSON and PNG bytes, independent of where it runs. The MCP server wraps it with file access; the browser can hand the same methods to an agent bridge.
//
// Everything is in millimetres. Deviation is signed as in core/analysis/compare.ts: positive = the model is short of the target (missing material), negative = it overshoots (excess).

import { bounds, boundsDiagonal, boundsSize, openEdgeCount, surfaceArea, transformMesh, triangleAreas, volume, type Bounds, type Mesh } from "@/core/mesh/mesh";
import { compareMeshes, type CompareResult } from "@/core/analysis/compare";
import { volumeDifference, type VolumeDifference } from "@/core/analysis/volume";
import { SurfaceQuery } from "@/core/analysis/surface";
import { deviationField } from "@/core/analysis/field";
import { axisPlane, frameFor, sectionMesh, type Section, type SectionFrame, type Vec3 } from "@/core/analysis/section";
import { sectionToScad } from "@/core/analysis/section-scad";
import { deviationColor, MODEL_COLOR, rgbHex, TARGET_COLOR, tagColor } from "@/core/colormap";
import { plotLoops, renderLayers, unionBounds, type Layer, type Pin, type ViewName } from "@/core/raster/raster";
import { connectedPieces, faceAt, meshAdjacency, type FaceFit, type MeshAdjacency } from "@/core/analysis/feature";
import { collectNotes, type Note, type NoteProblem } from "@/core/scad/notes";
import { encodePng } from "@/core/raster/png";
import { renderProject, type ParamValue, type Project, type RenderOutput } from "@/engine/pipeline";
import type { SourceTag } from "@/core/scad/instrument";
import type { Engine } from "@/engine/types";

export interface TargetTransform {
  /** Degrees about X, then Y, then Z — OpenSCAD's rotate([x, y, z]). */
  rotate?: Vec3;
  translate?: Vec3;
  scale?: number;
  /** After the transform: "bed" centres it on X/Y and stands it on Z=0, "origin" centres it. */
  place?: "none" | "bed" | "origin";
}

export interface ToolImage {
  png: Uint8Array;
  width: number;
  height: number;
}

export class WorkspaceError extends Error {}

interface TargetState {
  name: string;
  mesh: Mesh;
  query?: SurfaceQuery;
  adjacency?: MeshAdjacency;
}

interface ModelState {
  project: Project;
  output: RenderOutput;
  query?: SurfaceQuery;
  adjacency?: MeshAdjacency;
}

/** A note from the code, placed on the geometry of the render it was read with. */
export interface PlacedNote {
  /** The number on its pin. */
  id: number;
  /** The file gave no number; this one is only for this render. */
  numbered?: false;
  kind: "note" | "ask";
  file: string;
  line: number;
  text: string;
  /** The person's answer to a question. */
  answer?: string;
  on: "model" | "target";
  at?: Vec3;
  /** The code it is about: the call or module right below it — or, for a note on the target or one about no code, the code that made the model surface nearest its pin. */
  code?: { file: string; line: number; call: string; inModule?: string; found: "below the note" | "by its point"; distance?: number };
  /** Where its pin stands, mm. */
  pin?: Vec3;
  /** The face under the pin. */
  surface?: FaceFit extends infer F ? (F extends unknown ? Omit<F, "triangles"> : never) : never;
  /** How many separate pieces are traced to the code below it, when more than one (a module used more than once puts the same tags on every copy). */
  pieces?: number;
  warning?: string;
}

export interface NoteReport {
  /** The person's notes still to do. */
  open: PlacedNote[];
  /** Questions (@ask) the person has answered. */
  answered: PlacedNote[];
  /** Questions still waiting for an answer, by number. */
  waiting: number[];
  done: number;
  /** Open notes and answers not seen in an earlier render. */
  new: number[];
  problems: NoteProblem[];
}

const NOTE_COLOR: [number, number, number] = [0.96, 0.69, 0.13];
const ASK_COLOR: [number, number, number] = [0.22, 0.46, 0.86];

const round = (v: number, digits = 3) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};
const roundVec = (v: ArrayLike<number>, digits = 3) => Array.from(v, (x) => round(x, digits));

export class Workspace {
  target: TargetState | null = null;
  model: ModelState | null = null;
  tolerance = 0.1;
  /** The notes in the sources of the last render (failed renders included), placed on it. */
  notes: NoteReport | null = null;
  private placed: PlacedNote[] = [];
  private seenNotes = new Set<string>();

  constructor(readonly engine: Engine) {}

  setTarget(name: string, mesh: Mesh, transform: TargetTransform = {}) {
    let m = mesh;
    if (transform.scale && transform.scale !== 1) m = transformMesh(m, scaleMatrix(transform.scale));
    if (transform.rotate) m = transformMesh(m, rotationMatrix(transform.rotate));
    if (transform.translate) m = transformMesh(m, translationMatrix(transform.translate));
    if (transform.place && transform.place !== "none") {
      const b = bounds(m);
      const c = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
      m = transformMesh(m, translationMatrix([-c[0], -c[1], transform.place === "bed" ? -b.min[2] : -c[2]]));
    }
    this.target = { name, mesh: m };
    return this.targetInfo();
  }

  targetInfo() {
    const t = this.requireTarget();
    const b = bounds(t.mesh);
    const open = openEdgeCount(t.mesh);
    return {
      name: t.name,
      triangles: t.mesh.indices.length / 3,
      bounds: { min: roundVec(b.min), max: roundVec(b.max), size: roundVec(boundsSize(b)) },
      volume: open === 0 ? round(volume(t.mesh), 1) : null,
      area: round(surfaceArea(t.mesh), 1),
      watertight: open === 0,
      ...(open > 0 ? { openEdges: open, note: "The target is not closed: signs near its rims and the volume comparison are unreliable." } : {}),
    };
  }

  async render(project: Project, parameters?: Record<string, ParamValue>, signal?: AbortSignal) {
    const output = await renderProject(this.engine, project, { parameters, signal });
    if (output.ok) this.model = { project, output };
    const notes = this.readNotes(project, output);
    const summary = this.renderSummary(output);
    return notes ? { ...summary, notes } : summary;
  }

  renderSummary(output: RenderOutput) {
    const base = {
      ok: output.ok,
      ms: Math.round(output.ms),
      diagnostics: output.diagnostics.slice(0, 40),
      echo: output.echo.slice(0, 40),
      ...(output.traceNote ? { traceNote: output.traceNote } : {}),
    };
    if (!output.ok || !output.mesh) return base;
    const mesh = output.mesh;
    const b = bounds(mesh);
    const open = openEdgeCount(mesh);
    const parts = this.partsOf(output);
    return {
      ...base,
      triangles: mesh.indices.length / 3,
      bounds: { min: roundVec(b.min), max: roundVec(b.max), size: roundVec(boundsSize(b)) },
      volume: open === 0 ? round(volume(mesh), 1) : null,
      watertight: open === 0,
      parts: parts.slice(0, 40),
      ...(parts.length > 40 ? { morePartsOmitted: parts.length - 40 } : {}),
    };
  }

  /** Per source tag: how much of the render it made. */
  private partsOf(output: RenderOutput) {
    const mesh = output.mesh!;
    const areas = triangleAreas(mesh);
    const acc = new Map<number, { triangles: number; area: number }>();
    output.triTags!.forEach((tag, f) => {
      const e = acc.get(tag) ?? { triangles: 0, area: 0 };
      e.triangles++;
      e.area += areas[f];
      acc.set(tag, e);
    });
    return [...acc.entries()]
      .sort((a, b) => b[1].area - a[1].area)
      .map(([tag, e]) => ({ ...this.siteRef(tag, output), triangles: e.triangles, area: round(e.area, 1) }));
  }

  private siteRef(tag: number, output: RenderOutput = this.model!.output) {
    const site: SourceTag | undefined = output.tags[tag - 1];
    if (!site) return { tag, source: null as null | string };
    return { tag, file: site.file, line: site.line, ...(site.endLine !== site.line ? { endLine: site.endLine } : {}), call: site.snippet, ...(site.module ? { inModule: site.module } : {}) };
  }

  /** Read the notes in a render's sources and place them on it; null when there are none. */
  private readNotes(project: Project, output: RenderOutput): NoteReport | null {
    const { notes, problems } = collectNotes(project.files, output.trace?.result.parsed);
    const live = notes.filter((n) => n.kind !== "done");
    this.placed = live.map((n) => this.placeNote(n, output));
    const report: NoteReport = {
      open: this.placed.filter((n) => n.kind === "note"),
      answered: this.placed.filter((n) => n.kind === "ask" && n.answer !== undefined),
      waiting: this.placed.filter((n) => n.kind === "ask" && n.answer === undefined).map((n) => n.id),
      done: notes.length - live.length,
      new: [],
      problems,
    };
    for (const n of [...report.open, ...report.answered]) {
      // By the number written in the file: one given to an unnumbered note changes when other notes are added.
      const key = `${n.kind}\u0000${n.file}\u0000${n.numbered === false ? "" : n.id}\u0000${n.text}\u0000${n.answer ?? ""}`;
      if (!this.seenNotes.has(key)) report.new.push(n.id);
      this.seenNotes.add(key);
    }
    this.notes = notes.length > 0 || problems.length > 0 ? report : null;
    return this.notes;
  }

  private placeNote(n: Note, output: RenderOutput): PlacedNote {
    const out: PlacedNote = {
      id: n.pin,
      ...(n.id === null ? { numbered: false as const } : {}),
      kind: n.kind as "note" | "ask",
      file: n.file,
      line: n.line,
      text: n.text,
      ...(n.answer !== undefined ? { answer: n.answer } : {}),
      on: n.onTarget ? "target" : "model",
      ...(n.at ? { at: n.at } : {}),
    };
    const model = output.ok && output.mesh && this.model?.output === output ? this.model : null;
    const surfaceOf = (fit: FaceFit): PlacedNote["surface"] => {
      const { triangles: _t, ...rest } = fit;
      void _t;
      return rest as PlacedNote["surface"];
    };
    const reach = (mesh: Mesh) => Math.max(1, 0.05 * boundsDiagonal(bounds(mesh)));
    const nearestCode = (p: Vec3) => {
      if (!model?.output.trace) return undefined;
      const hit = (model.query ??= new SurfaceQuery(model.output.mesh!)).closest(...p);
      const tag = hit ? model.output.triTags![hit.tri] : 0;
      const site = tag ? model.output.tags[tag - 1] : undefined;
      if (!hit || !site) return undefined;
      return { file: site.file, line: site.line, call: site.snippet, ...(site.module ? { inModule: site.module } : {}), found: "by its point" as const, distance: round(hit.distance, 2) };
    };

    if (n.onTarget) {
      if (!this.target) return { ...out, warning: "No target is open to pin it on." };
      if (!n.at) return { ...out, warning: "A note on the target needs at [x, y, z] to say where." };
      const t = this.target;
      const hit = (t.query ??= new SurfaceQuery(t.mesh)).closest(...n.at)!;
      const code = nearestCode(hit.point);
      return {
        ...out,
        ...(code ? { code } : {}),
        pin: roundVec(hit.point, 2) as Vec3,
        surface: surfaceOf(faceAt(t.mesh, (t.adjacency ??= meshAdjacency(t.mesh)), hit.tri)),
        ...(hit.distance > reach(t.mesh) ? { warning: `The target's surface is ${round(hit.distance, 1)} mm from where the note was pinned: the target may be placed differently from when it was written.` } : {}),
      };
    }

    const below = n.owner ? { file: n.file, line: n.owner.line, call: n.owner.snippet, ...(n.owner.module ? { inModule: n.owner.module } : {}), found: "below the note" as const } : undefined;
    if (!model) return { ...out, ...(below ? { code: below } : {}), warning: "Not placed: the render failed." };
    const { output: o } = model;
    const mesh = o.mesh!;
    const adj = (model.adjacency ??= meshAdjacency(mesh));
    const sameTag = (tri: number) => (t: number) => o.triTags![t] === o.triTags![tri];
    const onPoint = (why: string): PlacedNote => {
      if (!n.at) return { ...out, ...(below ? { code: below } : {}), warning: `${why}; with at [x, y, z] it would be pinned there.` };
      const hit = (model.query ??= new SurfaceQuery(mesh)).closest(...n.at)!;
      const code = below ?? nearestCode(hit.point);
      return { ...out, ...(code ? { code } : {}), pin: roundVec(hit.point, 2) as Vec3, surface: surfaceOf(faceAt(mesh, adj, hit.tri, o.trace ? sameTag(hit.tri) : undefined)), warning: `${why}; pinned by its point.` };
    };
    if (!n.owner) return onPoint(`It is about no code (${n.unowned})`);
    if (!o.trace) return onPoint(o.traceNote ?? "The render was not traced");
    const tags = new Set(o.trace.tagsAt(n.file, n.owner.nameStart));
    const tris: number[] = [];
    o.triTags!.forEach((t, f) => {
      if (tags.has(t)) tris.push(f);
    });
    if (tris.length === 0) return onPoint("The code below it makes no surface in the render (cut away, or hidden by % or *)");

    const pieces = connectedPieces(adj, tris);
    // Pinned at its point on what the code makes; without one, in the middle of the largest piece.
    const candidates = n.at ? tris : pieces.reduce((best, p) => (pieceArea(adj, p) > pieceArea(adj, best) ? p : best));
    const aim: Vec3 = n.at ?? areaCentroid(mesh, adj, candidates);
    const sub = new SurfaceQuery({ positions: mesh.positions, indices: Uint32Array.from(candidates.flatMap((f) => [mesh.indices[3 * f], mesh.indices[3 * f + 1], mesh.indices[3 * f + 2]])) });
    const hit = sub.closest(...aim)!;
    const tri = candidates[hit.tri];
    const warnings: string[] = [];
    if (n.at && hit.distance > reach(mesh)) warnings.push(`What the code below it makes is now ${round(hit.distance, 1)} mm from where the note was pinned: the code has moved, or the note is above the wrong line.`);
    if (!n.at && pieces.length > 1) warnings.push(`${pieces.length} separate pieces are traced to the code below it; without at [x, y, z] the note is pinned on the largest.`);
    return {
      ...out,
      code: below!,
      pin: roundVec(hit.point, 2) as Vec3,
      surface: surfaceOf(faceAt(mesh, adj, tri, sameTag(tri))),
      ...(pieces.length > 1 ? { pieces: pieces.length } : {}),
      ...(warnings.length ? { warning: warnings.join(" ") } : {}),
    };
  }

  compare(opts: { tolerance?: number; samples?: number; volume?: boolean } = {}) {
    const target = this.requireTarget();
    const model = this.requireModel();
    if (opts.tolerance !== undefined) this.tolerance = opts.tolerance;
    const tq = (target.query ??= new SurfaceQuery(target.mesh));
    const mq = (model.query ??= new SurfaceQuery(model.output.mesh!));
    const result: CompareResult = compareMeshes(
      { target: target.mesh, model: model.output.mesh!, modelTags: model.output.triTags!, targetQuery: tq, modelQuery: mq },
      { tolerance: this.tolerance, samples: opts.samples ?? 30_000 },
    );
    let vol: VolumeDifference | null = null;
    const closed = openEdgeCount(target.mesh) === 0 && openEdgeCount(model.output.mesh!) === 0;
    if (opts.volume !== false && closed) {
      vol = volumeDifference(tq, mq, unionBounds([bounds(target.mesh), bounds(model.output.mesh!)]));
    }
    const stats = (s: CompareResult["target"]) => ({
      rms: round(s.rms),
      mean: round(s.mean),
      min: round(s.min),
      max: round(s.max),
      p95: round(s.p95),
      withinPct: round(s.withinPct, 1),
      missingPct: round(s.missingPct, 1),
      excessPct: round(s.excessPct, 1),
    });
    const targetVolume = closed ? volume(target.mesh) : null;
    return {
      tolerance: this.tolerance,
      signConvention: "positive = model short of target (missing material), negative = model overshoots (excess)",
      onTarget: stats(result.target),
      onModel: stats(result.model),
      ...(vol
        ? {
            volume: {
              missing: round(vol.missing, 1),
              excess: round(vol.excess, 1),
              ...(targetVolume ? { differencePctOfTarget: round((100 * (vol.missing + vol.excess)) / targetVolume, 2) } : {}),
              perAxis: vol.perAxis.map((p) => ({ axis: p.axis, missing: round(p.missing, 1), excess: round(p.excess, 1) })),
            },
          }
        : { volume: null, volumeNote: closed ? "skipped" : "skipped: a mesh is not closed" }),
      worstParts: result.tags.slice(0, 12).map((t) => ({
        ...this.siteRef(t.tag),
        rms: round(t.rms),
        mean: round(t.mean),
        worst: round(t.worst),
        withinPct: round(t.withinPct, 1),
        area: round(t.area, 1),
      })),
      hotspots: result.hotspots.map((h) => ({
        kind: h.kind,
        foundOn: h.side,
        center: roundVec(h.center, 2),
        min: roundVec(h.min, 2),
        max: roundVec(h.max, 2),
        area: round(h.area, 1),
        mean: round(h.mean),
        peak: round(h.peak),
        peakAt: roundVec(h.peakAt, 2),
        nearestCode: h.tags.map((t) => ({ ...this.siteRef(t.tag), share: round(t.share, 2) })),
      })),
    };
  }

  view(opts: {
    view?: ViewName | Vec3;
    model?: "source" | "plain" | "deviation" | "hidden";
    target?: "ghost" | "solid" | "deviation" | "hidden";
    width?: number;
    height?: number;
    focus?: { min: Vec3; max: Vec3 } | { center: Vec3; radius: number } | { note: number };
    highlight?: number[];
    /** Draw the pins of the open notes and questions. */
    notes?: boolean;
  }): { image: ToolImage; legend: unknown } {
    const layers: Layer[] = [];
    const legend: Record<string, unknown> = {};
    const modelMode = opts.model ?? (this.model ? "source" : "hidden");
    const targetMode = opts.target ?? (this.target ? (this.model ? "ghost" : "solid") : "hidden");
    const range = this.tolerance * 5;
    const fitList: Bounds[] = [];

    if (modelMode !== "hidden") {
      const model = this.requireModel();
      const mesh = model.output.mesh!;
      fitList.push(bounds(mesh));
      if (modelMode === "deviation") {
        const target = this.requireTarget();
        const field = deviationField(mesh, (target.query ??= new SurfaceQuery(target.mesh)), -1, this.mapEdge(), 250_000);
        layers.push({ positions: field.positions, indices: field.indices, vertexColors: colorsFor(field.values, this.tolerance, range), edges: true, edgeSource: mesh });
      } else {
        const tags = model.output.triTags!;
        const highlight = new Set(opts.highlight ?? []);
        const tri = new Float32Array(tags.length * 3);
        tags.forEach((tag, f) => {
          const c = modelMode === "source" ? tagColor(tag) : MODEL_COLOR;
          const dim = highlight.size > 0 && !highlight.has(tag);
          tri.set(dim ? [c[0] * 0.35 + 0.6, c[1] * 0.35 + 0.6, c[2] * 0.35 + 0.6] : c, 3 * f);
        });
        layers.push({ positions: mesh.positions, indices: mesh.indices, triColors: tri, edges: true });
        if (modelMode === "source") {
          legend.model = this.partsOf(model.output)
            .slice(0, 24)
            .map((p) => ({ color: rgbHex(tagColor(p.tag)), ...p }));
        }
      }
    }
    if (targetMode !== "hidden") {
      const target = this.requireTarget();
      fitList.push(bounds(target.mesh));
      if (targetMode === "deviation") {
        const model = this.requireModel();
        const field = deviationField(target.mesh, (model.query ??= new SurfaceQuery(model.output.mesh!)), 1, this.mapEdge(), 250_000);
        layers.push({ positions: field.positions, indices: field.indices, vertexColors: colorsFor(field.values, this.tolerance, range), edges: true, edgeSource: target.mesh });
      } else {
        layers.push({ positions: target.mesh.positions, indices: target.mesh.indices, color: TARGET_COLOR, ...(targetMode === "ghost" ? { opacity: 0.32 } : { edges: true }) });
        legend.target = targetMode === "ghost" ? "orange, see-through" : "orange";
      }
    }
    if (modelMode === "deviation" || targetMode === "deviation") {
      legend.deviation = {
        green: `within ±${this.tolerance} mm`,
        yellowToRed: `model short of target (missing material), red at +${round(range)} mm or more`,
        cyanToBlue: `model overshoots (excess material), blue at -${round(range)} mm or more`,
      };
    }
    if (layers.length === 0) throw new WorkspaceError("Nothing to show: open a target or render a model first.");
    let fit = unionBounds(fitList);
    let focus = opts.focus;
    if (focus && "note" in focus) {
      const id = focus.note;
      const note = this.placed.find((n) => n.id === id);
      if (!note?.pin) throw new WorkspaceError(note ? `Note ${id} has no pin to focus on${note.warning ? `: ${note.warning}` : "."}` : `There is no open note ${id}.`);
      // The face under the pin and the pin, with some room round them; around the pin alone where there is no distinct face.
      const face = note.surface && !(note.surface.kind === "freeform" && !note.surface.distinct) ? note.surface : null;
      if (face) {
        const min = face.min.map((v, i) => Math.min(v, note.pin![i])) as Vec3;
        const max = face.max.map((v, i) => Math.max(v, note.pin![i])) as Vec3;
        const pad = Math.max(1.5, 0.15 * Math.hypot(...boundsSize({ min, max })));
        focus = { min: min.map((v) => v - pad) as Vec3, max: max.map((v) => v + pad) as Vec3 };
      } else {
        focus = { center: note.pin, radius: Math.max(3, 0.08 * Math.hypot(...boundsSize(fit))) };
      }
    }
    const pins: Pin[] = [];
    if (opts.notes) {
      for (const n of this.placed) if (n.pin) pins.push({ at: n.pin, label: String(n.id), color: n.kind === "ask" ? ASK_COLOR : NOTE_COLOR });
      legend.notes = this.placed.map((n) => ({ id: n.id, pin: n.pin ? rgbHex(n.kind === "ask" ? ASK_COLOR : NOTE_COLOR) : "not placed", kind: n.kind, text: n.text }));
    }
    if (focus && "center" in focus) {
      const [x, y, z] = focus.center;
      const r = focus.radius;
      fit = { min: [x - r, y - r, z - r], max: [x + r, y + r, z + r] };
    } else if (focus) {
      fit = { min: focus.min, max: focus.max };
    }
    const width = clampInt(opts.width ?? 900, 64, 2000);
    const height = clampInt(opts.height ?? 700, 64, 2000);
    const img = renderLayers(layers, { view: opts.view ?? "iso", width, height, fit, pins });
    return { image: { png: encodePng(img.width, img.height, img.rgba), width, height }, legend };
  }

  section(opts: { axis?: "x" | "y" | "z"; at?: number; origin?: Vec3; normal?: Vec3; maxPoints?: number }) {
    let frame: SectionFrame;
    if (opts.axis) frame = axisPlane(opts.axis, opts.at ?? 0);
    else if (opts.origin && opts.normal) frame = frameFor({ origin: opts.origin, normal: opts.normal });
    else throw new WorkspaceError("Give either axis and at, or origin and normal.");
    const maxPoints = opts.maxPoints ?? 120;
    const out: Record<string, unknown> = {
      plane: { origin: frame.origin, normal: roundVec(frame.normal), u: roundVec(frame.u), v: roundVec(frame.v) },
      coordinates: "2D points are (u, v) in the plane: origin + u·U + v·V. Counter-clockwise loops are material outlines, clockwise ones holes.",
    };
    const series = [];
    const describe = (s: Section) =>
      s.loops.map((l) => ({
        area: round(l.area, 2),
        role: l.area >= 0 ? "outline" : "hole",
        ...(l.shape.kind === "polygon"
          ? { kind: "polygon", points: l.shape.points.length <= maxPoints ? l.shape.points : thin(l.shape.points, maxPoints), pointCount: l.shape.points.length }
          : l.shape),
        ...(l.closed ? {} : { open: true }),
      }));
    if (this.target) {
      const s = sectionMesh(this.target.mesh, frame, { simplify: 0.005 });
      out.target = describe(s);
      out.targetAsScad = sectionToScad(s);
      series.push({ loops: s.loops.map((l) => l.points), color: TARGET_COLOR, width: 6 });
    }
    if (this.model) {
      const s = sectionMesh(this.model.output.mesh!, frame, { simplify: 0.005 });
      out.model = describe(s);
      out.modelAsScad = sectionToScad(s);
      series.push({ loops: s.loops.map((l) => l.points), color: [0.2, 0.36, 0.78] as [number, number, number], width: 2 });
    }
    if (series.length === 0) throw new WorkspaceError("Nothing to cut: open a target or render a model first.");
    const plot = plotLoops(series, 800, 640);
    out.picture = { target: "orange (thick)", model: "blue (thin)", gridStepMm: plot.grid, axesDrawnDarker: "u = 0 and v = 0" };
    return { result: out, image: { png: encodePng(plot.width, plot.height, plot.rgba), width: plot.width, height: plot.height } };
  }

  /** Source → geometry (a line) or geometry → source (a point). */
  trace(opts: { file?: string; line?: number; point?: Vec3 }) {
    const model = this.requireModel();
    const output = model.output;
    const trace = output.trace;
    if (!trace) throw new WorkspaceError(output.traceNote ?? "The last render was not traced.");
    if (opts.point) {
      const hit = (model.query ??= new SurfaceQuery(output.mesh!)).closest(...opts.point);
      if (!hit) throw new WorkspaceError("The model is empty.");
      const tag = output.triTags![hit.tri];
      return { distance: round(hit.distance), closestPoint: roundVec(hit.point), ...(tag ? this.siteRef(tag) : { source: "untraced" }) };
    }
    if (opts.line === undefined) throw new WorkspaceError("Give a line (and file) or a point.");
    const file = opts.file ?? model.project.main;
    const src = model.project.files[file];
    if (src === undefined) throw new WorkspaceError(`No file ${file} in the last render.`);
    const lineStart = src.split("\n").slice(0, opts.line - 1).reduce((s, l) => s + l.length + 1, 0);
    const tags = trace.tagsOnLine(file, opts.line, lineStart);
    const mesh = output.mesh!;
    const areas = triangleAreas(mesh);
    return {
      file,
      line: opts.line,
      produces: tags.map((tag) => {
        let triangles = 0, area = 0;
        const min: Vec3 = [Infinity, Infinity, Infinity];
        const max: Vec3 = [-Infinity, -Infinity, -Infinity];
        output.triTags!.forEach((t, f) => {
          if (t !== tag) return;
          triangles++;
          area += areas[f];
          for (let k = 0; k < 3; k++) {
            const v = mesh.indices[3 * f + k];
            for (let d = 0; d < 3; d++) {
              min[d] = Math.min(min[d], mesh.positions[3 * v + d]);
              max[d] = Math.max(max[d], mesh.positions[3 * v + d]);
            }
          }
        });
        return { ...this.siteRef(tag), triangles, area: round(area, 1), ...(triangles ? { bounds: { min: roundVec(min), max: roundVec(max) } } : { note: "makes no surface in the result (cut away, or hidden by %/*)" }) };
      }),
    };
  }

  /** Map resolution for colour maps: about 1/150 of the part, never finer than the tolerance needs. */
  private mapEdge(): number {
    const list: Bounds[] = [];
    if (this.target) list.push(bounds(this.target.mesh));
    if (this.model?.output.mesh) list.push(bounds(this.model.output.mesh));
    const s = boundsSize(unionBounds(list));
    return Math.max(Math.hypot(...s) / 150, this.tolerance / 2);
  }

  private requireTarget(): TargetState {
    if (!this.target) throw new WorkspaceError("No target mesh is open.");
    return this.target;
  }

  private requireModel(): ModelState {
    if (!this.model?.output.mesh) throw new WorkspaceError("Nothing rendered yet (or the last render failed).");
    return this.model;
  }
}

function colorsFor(values: Float32Array, tol: number, range: number): Float32Array {
  const out = new Float32Array(values.length * 3);
  for (let i = 0; i < values.length; i++) out.set(deviationColor(values[i], tol, range), 3 * i);
  return out;
}

function thin<T>(points: T[], max: number): T[] {
  const step = points.length / max;
  return Array.from({ length: max }, (_, i) => points[Math.floor(i * step)]);
}

function clampInt(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.round(v)));
}

function translationMatrix([x, y, z]: Vec3): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
}

function scaleMatrix(s: number): number[] {
  return [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1];
}

/** OpenSCAD's rotate([x, y, z]): about X, then Y, then Z (R = Rz·Ry·Rx), degrees. */
export function rotationMatrix([ax, ay, az]: Vec3): number[] {
  const [cx, sx] = [Math.cos((ax * Math.PI) / 180), Math.sin((ax * Math.PI) / 180)];
  const [cy, sy] = [Math.cos((ay * Math.PI) / 180), Math.sin((ay * Math.PI) / 180)];
  const [cz, sz] = [Math.cos((az * Math.PI) / 180), Math.sin((az * Math.PI) / 180)];
  // Row-major R = Rz·Ry·Rx, then stored column-major.
  const r = [
    [cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx],
    [sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx],
    [-sy, cy * sx, cy * cx],
  ];
  return [r[0][0], r[1][0], r[2][0], 0, r[0][1], r[1][1], r[2][1], 0, r[0][2], r[1][2], r[2][2], 0, 0, 0, 0, 1];
}

function pieceArea(adj: MeshAdjacency, tris: number[]): number {
  let a = 0;
  for (const f of tris) a += adj.areas[f];
  return a;
}

function areaCentroid(mesh: Mesh, adj: MeshAdjacency, tris: number[]): Vec3 {
  const c: Vec3 = [0, 0, 0];
  let total = 0;
  for (const f of tris) {
    const a = adj.areas[f];
    total += a;
    for (let k = 0; k < 3; k++) for (let d = 0; d < 3; d++) c[d] += (a * mesh.positions[3 * mesh.indices[3 * f + k] + d]) / 3;
  }
  return total > 0 ? [c[0] / total, c[1] / total, c[2] / total] : [mesh.positions[3 * mesh.indices[3 * tris[0]]], mesh.positions[3 * mesh.indices[3 * tris[0]] + 1], mesh.positions[3 * mesh.indices[3 * tris[0]] + 2]];
}
