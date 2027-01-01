// The workspace as an agent sees it: a target mesh, the latest render with its source tags, and the measurements between them — as plain JSON and PNG bytes, independent of where it runs. The MCP server wraps it with file access; the browser can hand the same methods to an agent bridge.
//
// Everything is in millimetres. Deviation is signed as in core/analysis/compare.ts: positive = the model is short of the target (missing material), negative = it overshoots (excess).

import { bounds, boundsSize, openEdgeCount, surfaceArea, transformMesh, triangleAreas, volume, type Bounds, type Mesh } from "@/core/mesh/mesh";
import { compareMeshes, type CompareResult } from "@/core/analysis/compare";
import { volumeDifference, type VolumeDifference } from "@/core/analysis/volume";
import { SurfaceQuery } from "@/core/analysis/surface";
import { deviationField } from "@/core/analysis/field";
import { axisPlane, frameFor, sectionMesh, simplifyToCount, type Section, type SectionFrame, type Vec3 } from "@/core/analysis/section";
import { sectionToScad } from "@/core/analysis/section-scad";
import { deviationColor, MODEL_COLOR, noteColor, rgbHex, TARGET_COLOR, tagColor, type RGB } from "@/core/colormap";
import { plotLoops, renderLayers, unionBounds, type Layer, type Line, type Pin, type ViewName } from "@/core/raster/raster";
import { connectedPieces, growFace, meshAdjacency, type MeshAdjacency } from "@/core/analysis/feature";
import { meshTopology, nearestEdge, type MeshTopology } from "@/core/analysis/topology";
import { describeAt, notePins, placeNote, type NoteModel, type PlaceContext, type PlacedNote } from "@/core/analysis/place-notes";
import { wallAt } from "@/core/analysis/measure";
import { checkPrintability, solidPieces, type PrintIssue, type PrintSettings } from "@/core/analysis/printability";
import { parameterVariants } from "./param-check";
import { clearanceBetween, splitPieces, type Clearance } from "@/core/analysis/clearance";
import { isolateStatement, topStatements } from "@/core/scad/code-tools";
import { collectNotes, type Note, type NoteElement, type NoteProblem } from "@/core/scad/notes";
import { closeNote, insertNoteAbove, insertTargetNote, nextNoteId } from "@/core/scad/note-edit";

export type { PlacedNote } from "@/core/analysis/place-notes";
import { encodePng } from "@/core/raster/png";
import { customizerParams, renderProject, type ParamValue, type Project, type RenderOutput } from "@/engine/pipeline";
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
  topology?: MeshTopology;
}

interface ModelState {
  project: Project;
  output: RenderOutput;
  query?: SurfaceQuery;
  adjacency?: MeshAdjacency;
  topology?: MeshTopology;
}

export interface NoteReport {
  /** The person's notes still to do. */
  open: PlacedNote[];
  /** Questions (@ask) the person has answered. */
  answered: PlacedNote[];
  /** Questions still waiting for an answer, by number. */
  waiting: number[];
  done: number;
  /** The done ones, by number: closed by the agent (the text says what it did) or by the person. A note the person dismissed is gone from the code. */
  doneNotes: { id: number; text: string }[];
  /** Open notes and answers not seen in an earlier render. */
  new: number[];
  problems: NoteProblem[];
}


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
  /** The open notes and questions of the last render, placed on it. */
  private placed: PlacedNote[] = [];
  /** Every note of the last render, done ones included, placed on it: what view can show on request. */
  private placedAll: PlacedNote[] = [];
  /** The last printability check, for view to show where its problems are. */
  private lastPrint: { on: "model" | "target"; mesh: Mesh; issues: PrintIssue[] } | null = null;
  /** The parts the last clearance measured, for view { model: "parts" }, and the render they were measured on. */
  private lastParts: { parts: { label: string; mesh: Mesh }[]; render: Mesh | null } | null = null;
  /** The sources the notes were read from and the notes themselves, for note edits. */
  private noteSource: { project: Project; output: RenderOutput; list: Note[]; edited?: boolean } | null = null;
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

  /** Forget the target (one left open from an earlier task), so pictures and compare are about the model alone. */
  closeTarget() {
    const had = this.target?.name ?? null;
    this.target = null;
    return { closed: had };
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
    const rendered = await this.produce(project, parameters, signal);
    return this.adopt(rendered.project, rendered.output);
  }

  /** Make the render: here through the engine. In a browser tab the app renders (src/app/agent-bridge.ts), so the viewport, the notes and the comparison follow, and hands back what it rendered. */
  protected async produce(project: Project, parameters?: Record<string, ParamValue>, signal?: AbortSignal): Promise<{ project: Project; output: RenderOutput }> {
    return { project, output: await renderProject(this.engine, project, { parameters, signal }) };
  }

  /** Take a render as the model — one made here, or one the person made in the app — with its notes read and placed; returns what render returns. */
  adopt(project: Project, output: RenderOutput) {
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
    this.noteSource = { project, output, list: notes };
    const model = output.ok && output.mesh && this.model?.output === output ? this.model : null;
    // All are placed, so a done one can be shown when asked for; the agent works on the open ones.
    this.placedAll = this.withPlaceContext(model, "the render failed", output.traceNote, (ctx) => notes.map((n) => placeNote(n, n.owner && output.trace ? output.trace.tagsAt(n.file, n.owner.nameStart) : null, ctx)));
    this.placed = this.placedAll.filter((n) => n.kind !== "done");
    const doneNotes = this.placedAll.filter((n) => n.kind === "done").map((n) => ({ id: n.id, text: n.text }));
    const report: NoteReport = {
      open: this.placed.filter((n) => n.kind === "note"),
      answered: this.placed.filter((n) => n.kind === "ask" && n.answer !== undefined),
      waiting: this.placed.filter((n) => n.kind === "ask" && n.answer === undefined).map((n) => n.id),
      done: doneNotes.length,
      doneNotes,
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
    const apart = boundsApart(bounds(target.mesh), bounds(model.output.mesh!));
    return {
      ...(apart ? { warning: apart } : {}),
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
    /** parts: the parts the last clearance measured, each in its own colour (an assembly's statements rendered on their own, where the render merges them). */
    model?: "source" | "plain" | "deviation" | "parts" | "hidden";
    target?: "ghost" | "solid" | "deviation" | "hidden";
    width?: number;
    height?: number;
    focus?: { min: Vec3; max: Vec3 } | { center: Vec3; radius: number } | { note: number };
    highlight?: number[];
    /** Notes to show, pinned and with what each is on lit up in its colour: true for every open note and question, or the numbers of the ones to show (done ones too, in grey). Focusing a note shows it alone unless notes says otherwise. */
    notes?: boolean | number[];
    /** Tint where the last FDM check found problems: red for errors, orange for warnings. */
    issues?: boolean;
    /** Cut the picture open at a plane: an axis cut (keep "below" — the default — or "above" the coordinate), or any plane by a point and a normal, cutting away the side the normal points to. Cut faces are hatched in each part's colour, with the outline at the cut drawn over them. */
    cut?: { axis: "x" | "y" | "z"; at: number; keep?: "below" | "above" } | { origin: Vec3; normal: Vec3 };
  }): { image: ToolImage; legend: unknown } {
    const layers: Layer[] = [];
    const legend: Record<string, unknown> = {};
    const shown = this.shownNotes(opts.notes, opts.focus);
    const lit = this.litNotes(shown);
    if (opts.issues) legend.issues = this.litIssues(lit);
    // With notes or problems shown the model is grey unless asked otherwise, so their colours stand out from the per-line ones.
    const modelMode = opts.model ?? (this.model ? (shown.length || opts.issues ? "plain" : "source") : "hidden");
    const targetMode = opts.target ?? (this.target && modelMode !== "parts" ? (this.model ? "ghost" : "solid") : "hidden");
    const range = this.tolerance * 5;
    const fitList: Bounds[] = [];

    const partOutlines: { mesh: Mesh; color: RGB }[] = [];
    if (modelMode === "parts") {
      if (!this.lastParts) throw new WorkspaceError("No parts to show: model \"parts\" shows the parts the last clearance measured.");
      const { parts, render } = this.lastParts;
      parts.forEach((p, i) => {
        const color = PIECE_COLORS[i % PIECE_COLORS.length];
        fitList.push(bounds(p.mesh));
        layers.push({ positions: p.mesh.positions, indices: p.mesh.indices, color, edges: true });
        partOutlines.push({ mesh: p.mesh, color: [0.55 + 0.45 * color[0], 0.55 + 0.45 * color[1], 0.55 + 0.45 * color[2]] });
      });
      legend.model = {
        parts: parts.map((p, i) => ({ color: rgbHex(PIECE_COLORS[i % PIECE_COLORS.length]), part: p.label })),
        ...(render && this.model?.output.mesh !== render ? { stale: "measured before the last render: run clearance again" } : {}),
      };
    } else if (modelMode !== "hidden") {
      const model = this.requireModel();
      const mesh = model.output.mesh!;
      fitList.push(bounds(mesh));
      if (modelMode === "deviation") {
        const target = this.requireTarget();
        const field = deviationField(mesh, (target.query ??= new SurfaceQuery(target.mesh)), -1, this.mapEdge(), 250_000);
        layers.push({ positions: field.positions, indices: field.indices, vertexColors: colorsFor(field.values, this.tolerance, range), edges: true, edgeSource: mesh, ...(opts.cut ? { capColors: capColorsFor(mesh, (model.adjacency ??= meshAdjacency(mesh)), null, field.sourceTri) } : {}), ...tintFor(lit.model, lit.colors, field.sourceTri) });
      } else {
        const tags = model.output.triTags!;
        const highlight = new Set(opts.highlight ?? []);
        const tri = new Float32Array(tags.length * 3);
        tags.forEach((tag, f) => {
          const c = modelMode === "source" ? tagColor(tag) : MODEL_COLOR;
          const dim = highlight.size > 0 && !highlight.has(tag);
          tri.set(dim ? [c[0] * 0.35 + 0.6, c[1] * 0.35 + 0.6, c[2] * 0.35 + 0.6] : c, 3 * f);
        });
        const caps = opts.cut ? { capColors: capColorsFor(mesh, (model.adjacency ??= meshAdjacency(mesh)), modelMode === "source" ? (f) => tagColor(tags[f]) : null) } : {};
        layers.push({ positions: mesh.positions, indices: mesh.indices, triColors: tri, edges: true, ...caps, ...tintFor(lit.model, lit.colors) });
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
        layers.push({ positions: field.positions, indices: field.indices, vertexColors: colorsFor(field.values, this.tolerance, range), edges: true, edgeSource: target.mesh, ...(opts.cut ? { capColors: capColorsFor(target.mesh, (target.adjacency ??= meshAdjacency(target.mesh)), () => TARGET_COLOR, field.sourceTri) } : {}), ...tintFor(lit.target, lit.colors, field.sourceTri) });
      } else {
        layers.push({ positions: target.mesh.positions, indices: target.mesh.indices, color: TARGET_COLOR, ...(targetMode === "ghost" ? { opacity: 0.32 } : { edges: true }), ...tintFor(lit.target, lit.colors) });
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
      const note = this.placedAll.find((n) => n.id === id);
      const pins = note ? notePins(note) : [];
      if (!note || pins.length === 0) throw new WorkspaceError(note ? `Note ${id} has no pin to focus on${note.warning ? `: ${note.warning}` : "."}` : `There is no note ${id}.`);
      // The face under the pin and the pin, with some room round them; around the pin alone where there is no distinct face.
      const face = note.surface && !(note.surface.kind === "freeform" && !note.surface.distinct) ? note.surface : null;
      if (pins.length > 1) {
        // Every place of the note, with some room round them.
        const min = [0, 1, 2].map((d) => Math.min(...pins.map((p) => p.pin[d]))) as Vec3;
        const max = [0, 1, 2].map((d) => Math.max(...pins.map((p) => p.pin[d]))) as Vec3;
        const pad = Math.max(3, 0.15 * Math.hypot(...boundsSize({ min, max })));
        focus = { min: min.map((v) => v - pad) as Vec3, max: max.map((v) => v + pad) as Vec3 };
      } else if (face && note.pin) {
        const min = face.min.map((v, i) => Math.min(v, note.pin![i])) as Vec3;
        const max = face.max.map((v, i) => Math.max(v, note.pin![i])) as Vec3;
        const pad = Math.max(1.5, 0.15 * Math.hypot(...boundsSize({ min, max })));
        focus = { min: min.map((v) => v - pad) as Vec3, max: max.map((v) => v + pad) as Vec3 };
      } else {
        focus = { center: pins[0].pin, radius: Math.max(3, 0.08 * Math.hypot(...boundsSize(fit))) };
      }
    }
    const pins: Pin[] = [];
    if (shown.length) {
      // Each note in its own colour, the same at all its places; done ones in grey.
      for (const n of shown) for (const p of notePins(n)) pins.push({ at: p.pin, label: String(n.id), color: colorOfNote(n) });
      legend.notes = shown.map((n) => {
        const count = notePins(n).length;
        const what = lit.what.get(n.id);
        return { id: n.id, pin: count ? rgbHex(colorOfNote(n)) : "not placed", ...(count > 1 ? { pins: count } : {}), ...(what?.length ? { lit: what } : {}), kind: n.kind, text: n.text };
      });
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
    let clip: { normal: Vec3; offset: number; overlaps?: Vec3[][][] } | undefined;
    let view = opts.view ?? "iso";
    const lines = [...lit.lines];
    if (opts.cut) {
      const plane = cutPlane(opts.cut);
      clip = { normal: plane.normal, offset: plane.normal[0] * plane.origin[0] + plane.normal[1] * plane.origin[1] + plane.normal[2] * plane.origin[2] };
      // The outline at the cut, exact, over the hatched faces: white on the model, orange on the target.
      const frame = frameFor({ origin: plane.origin, normal: plane.normal });
      const outline = (mesh: Mesh, color: RGB) => {
        const closed: Vec3[][] = [];
        for (const loop of sectionMesh(mesh, frame).loops) {
          const pts = loop.points.map(([u, v]) => [0, 1, 2].map((d) => frame.origin[d] + u * frame.u[d] + v * frame.v[d]) as Vec3);
          if (loop.closed && pts.length) closed.push([...pts]);
          if (loop.closed && pts.length) pts.push(pts[0]);
          lines.push({ points: pts, color, behind: "hidden" });
        }
        return closed;
      };
      if (modelMode === "parts") {
        const sections = partOutlines.map((p) => outline(p.mesh, p.color));
        clip.overlaps = sections;
      }
      else if (modelMode !== "hidden") outline(this.model!.output.mesh!, [0.97, 0.97, 0.98]);
      if (targetMode !== "hidden") outline(this.target!.mesh, TARGET_COLOR);
      // Looking into the cut from the side cut away, a little from above and in front, unless told otherwise.
      if (!opts.view) view = normalize3([plane.normal[0] + 0.3, plane.normal[1] - 0.38, plane.normal[2] + 0.25]);
      // Frame what is left of an axis cut.
      if (!opts.focus && "axis" in opts.cut) {
        const d = "xyz".indexOf(opts.cut.axis);
        const keepBelow = (opts.cut.keep ?? "below") === "below";
        fit = { min: [...fit.min] as Vec3, max: [...fit.max] as Vec3 };
        if (keepBelow) fit.max[d] = Math.max(fit.min[d], Math.min(fit.max[d], opts.cut.at));
        else fit.min[d] = Math.min(fit.max[d], Math.max(fit.min[d], opts.cut.at));
      }
      legend.cut = {
        removed: "axis" in opts.cut ? `${opts.cut.axis} ${(opts.cut.keep ?? "below") === "below" ? ">" : "<"} ${opts.cut.at}` : `the side the normal [${roundVec(plane.normal).join(", ")}] points to from [${roundVec(plane.origin).join(", ")}]`,
        faces: modelMode === "parts" ? "cut faces hatched in each part's colour, with its outline at the cut in a lighter shade: where two parts overlap at the cut, red and cross-hatched" : "cut faces hatched, one colour per solid piece (its main colour); the lines on them are the outline at the cut (white: model, orange: target)",
      };
    }
    const img = renderLayers(layers, { view, width, height, fit, pins, lines, ...(clip ? { clip } : {}) });
    return { image: { png: encodePng(img.width, img.height, img.rgba), width, height }, legend };
  }

  section(opts: { axis?: "x" | "y" | "z"; at?: number; origin?: Vec3; normal?: Vec3; maxPoints?: number }) {
    let frame: SectionFrame;
    if (opts.axis) frame = axisPlane(opts.axis, opts.at ?? 0);
    else if (opts.origin && opts.normal) frame = frameFor({ origin: opts.origin, normal: opts.normal });
    else throw new WorkspaceError("Give either axis and at, or origin and normal.");
    const maxPoints = Math.max(4, opts.maxPoints ?? 60);
    const out: Record<string, unknown> = {
      plane: { origin: frame.origin, normal: roundVec(frame.normal), u: roundVec(frame.u), v: roundVec(frame.v) },
      coordinates: "2D points are (u, v) in the plane: origin + u·U + v·V — for an x cut (y, z), a y cut (x, z), a z cut (x, y). Counter-clockwise loops are material outlines, clockwise ones holes.",
    };
    const series = [];
    // Polygons longer than maxPoints are simplified, not sampled, so their corners stay; the JSON and the OpenSCAD carry the same points.
    const fitted = (s: Section): Section => ({
      ...s,
      loops: s.loops.map((l) => {
        if (l.shape.kind !== "polygon") return l;
        const fit = simplifyToCount(l.shape.points, maxPoints);
        return fit.epsilon ? { ...l, shape: { kind: "polygon" as const, points: fit.points }, simplifiedWithin: fit.epsilon } : l;
      }),
    });
    const describe = (s: Section, fit: Section) =>
      fit.loops.map((l, i) => ({
        area: round(l.area, 2),
        role: l.area >= 0 ? "outline" : "hole",
        ...(l.shape.kind === "polygon" ? { kind: "polygon", ...extent(s.loops[i].points), points: l.shape.points.map((p) => roundVec(p)), pointCount: s.loops[i].points.length } : l.shape),
        ...("simplifiedWithin" in l ? { simplifiedWithin: round(l.simplifiedWithin as number, 3) } : {}),
        ...(l.closed ? {} : { open: true }),
      }));
    if (this.target) {
      const s = sectionMesh(this.target.mesh, frame, { simplify: 0.005 });
      const fit = fitted(s);
      out.target = describe(s, fit);
      out.targetAsScad = sectionToScad(fit);
      series.push({ loops: s.loops.map((l) => l.points), color: TARGET_COLOR, width: 6 });
    }
    if (this.model) {
      const s = sectionMesh(this.model.output.mesh!, frame, { simplify: 0.005 });
      const fit = fitted(s);
      out.model = describe(s, fit);
      out.modelAsScad = sectionToScad(fit);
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

  /** The notes a picture shows: every open one for true, the ones numbered for a list (done ones too), or the one focused on. */
  private shownNotes(notes: boolean | number[] | undefined, focus: { note: number } | object | undefined): PlacedNote[] {
    if (notes === true) return this.placed;
    if (Array.isArray(notes)) {
      const missing = notes.filter((id) => !this.placedAll.some((n) => n.id === id));
      if (missing.length) throw new WorkspaceError(`There is no note ${missing.join(", ")}. Notes: ${this.placedAll.map((n) => n.id).join(", ") || "none"}.`);
      return this.placedAll.filter((n) => notes.includes(n.id));
    }
    if (notes === undefined && focus && "note" in focus) return this.placedAll.filter((n) => n.id === focus.note);
    return [];
  }

  /** What the shown notes are on, lit up as the browser does: a face as a tint over its triangles, an edge as a line; a corner has its pin. */
  private litNotes(shown: PlacedNote[]): { model: Uint8Array | null; target: Uint8Array | null; colors: RGB[]; lines: Line[]; what: Map<number, string[]> } {
    const out = { model: null as Uint8Array | null, target: null as Uint8Array | null, colors: [] as RGB[], lines: [] as Line[], what: new Map<number, string[]>() };
    for (const n of shown) {
      const onTarget = n.on === "target";
      const geom = onTarget ? this.target : this.model?.output.mesh ? this.model : null;
      if (!geom) continue;
      const mesh = onTarget ? this.target!.mesh : this.model!.output.mesh!;
      const tags = onTarget ? null : this.model!.output.triTags!;
      const color = colorOfNote(n);
      out.colors.push(color);
      const index = out.colors.length;
      const places = n.locations ? n.locations.map((l) => ({ pin: l.pin, element: l.element ?? "face" })) : [{ pin: n.pin, element: n.element ?? "face" }];
      const what: string[] = [];
      out.what.set(n.id, what);
      for (const { pin, element } of places) {
        if (!pin) continue;
        const adj = (geom.adjacency ??= meshAdjacency(mesh));
        if (element === "edge") {
          const topo = (geom.topology ??= meshTopology(mesh, adj));
          const hit = topo.crisp ? nearestEdge(mesh, topo, pin) : null;
          if (hit) out.lines.push({ points: topo.edges[hit.edge].verts.map((v) => [mesh.positions[3 * v], mesh.positions[3 * v + 1], mesh.positions[3 * v + 2]] as Vec3), color });
          what.push(hit ? "edge" : "pin");
          continue;
        }
        if (element === "corner") {
          what.push("corner");
          continue;
        }
        const hit = (geom.query ??= new SurfaceQuery(mesh)).closest(...pin);
        if (!hit) continue;
        const tris = growFace(adj, hit.tri, tags ? { within: (t) => tags[t] === tags[hit.tri] } : {});
        // A face that runs over most of the part (a scan, a part rounded all over) is no place: the pin says where.
        let area = 0, total = 0;
        for (const f of tris) area += adj.areas[f];
        for (const a of adj.areas) total += a;
        if (area > 0.5 * total) {
          what.push("pin");
          continue;
        }
        const mask = onTarget ? (out.target ??= new Uint8Array(adj.areas.length)) : (out.model ??= new Uint8Array(adj.areas.length));
        for (const f of tris) mask[f] = index;
        what.push("face");
      }
    }
    return out;
  }

  /** The last printability check's problems as tints on the mesh it checked (notes drawn over them keep their colour). */
  private litIssues(lit: { model: Uint8Array | null; target: Uint8Array | null; colors: RGB[] }): unknown {
    const last = this.lastPrint;
    if (!last) throw new WorkspaceError("Run check_print first: issues shows where its problems are.");
    const current = last.on === "model" ? this.model?.output.mesh : this.target?.mesh;
    if (current !== last.mesh) return `The ${last.on} changed since the last check_print: run it again to see its problems.`;
    const palette: Record<PrintIssue["severity"], RGB> = { error: [0.85, 0.12, 0.12], warning: [0.96, 0.52, 0.08] };
    const index: Partial<Record<PrintIssue["severity"], number>> = {};
    const mask = last.on === "model" ? (lit.model ??= new Uint8Array(last.mesh.indices.length / 3)) : (lit.target ??= new Uint8Array(last.mesh.indices.length / 3));
    const notes = lit.colors.length;
    // Warnings first, so an error over the same triangles wins; a note's tint stays.
    for (const issue of [...last.issues].reverse()) {
      if (!issue.tris) continue;
      const n = (index[issue.severity] ??= (lit.colors.push(palette[issue.severity]), lit.colors.length));
      for (const f of issue.tris) if (!mask[f] || mask[f] > notes) mask[f] = n;
    }
    return { on: last.on, red: "errors", orange: "warnings", shown: last.issues.filter((i) => i.tris).length };
  }

  /** Whether the model (or the target) prints on an FDM printer as it stands: see printability.ts. Each problem comes with where it is and, on the model, the code that made it. */
  checkPrint(opts: { on?: "model" | "target"; settings?: Partial<PrintSettings> } = {}) {
    const on = opts.on ?? (this.model?.output.mesh ? "model" : "target");
    const geom = on === "target" ? this.requireTarget() : this.requireModel();
    const mesh = on === "target" ? this.target!.mesh : this.model!.output.mesh!;
    const report = checkPrintability(mesh, { settings: opts.settings, adjacency: (geom.adjacency ??= meshAdjacency(mesh)), query: (geom.query ??= new SurfaceQuery(mesh)) });
    this.lastPrint = { on, mesh, issues: report.issues };
    const tags = on === "model" ? this.model!.output.triTags : null;
    const codeOf = (tris?: number[]) => {
      if (!tags || !tris?.length) return {};
      const count = new Map<number, number>();
      for (const f of tris) if (tags[f]) count.set(tags[f], (count.get(tags[f]) ?? 0) + 1);
      const top = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
      return top ? { code: this.siteRef(top[0]) } : {};
    };
    const issues = report.issues.map(({ tris, ...rest }) => ({ ...rest, ...codeOf(tris) }));
    const errors = issues.filter((i) => i.severity === "error").length;
    return {
      ok: report.ok,
      on,
      verdict: report.ok ? (issues.length ? `prints, with ${issues.length} warning${issues.length === 1 ? "" : "s"}` : "prints as it stands") : `won't print as it stands: ${errors} error${errors === 1 ? "" : "s"}`,
      settings: report.settings,
      size: report.size,
      pieces: report.pieces,
      issues,
      ...(issues.length ? { next: "view { issues: true } tints where they are; focus on an issue's min/max to look closer." } : {}),
    };
  }

  /** Render the design across its customizer parameters (each at the ends of its range, each option, each switch flipped, all at min, all at max, a few mixes) and say which values break it: OpenSCAD errors, nothing rendered, a part that comes apart or joins up, a mesh that isn't closed, new OpenSCAD warnings, or no effect at all — for any process. With `fdm`, also the FDM check's new problems. The last render is left as it is. */
  async checkParameters(project: Project, opts: { only?: string[]; combinations?: number; max?: number; fdm?: boolean; settings?: Partial<PrintSettings>; signal?: AbortSignal } = {}) {
    const started = performance.now();
    const params = await customizerParams(this.engine, project, opts.signal);
    if (params.length === 0) throw new WorkspaceError("The file has no customizer parameters: variables at the top, before the first module or geometry, with a range comment like width = 40; // [10:5:100].");
    const unknown = (opts.only ?? []).filter((n) => !params.some((p) => p.name === n));
    if (unknown.length) throw new WorkspaceError(`No parameter ${unknown.join(", ")}. Parameters: ${params.map((p) => p.name).join(", ")}.`);
    const { variants, notChecked } = parameterVariants(params, { only: opts.only, combinations: opts.combinations, max: opts.max ?? 30 });
    const run = async (set: Record<string, ParamValue>) => {
      const out = await renderProject(this.engine, project, { parameters: set, trace: false, signal: opts.signal });
      const errors = out.diagnostics.filter((d) => d.severity === "error").map((d) => `${d.line ? `line ${d.line}: ` : ""}${d.message}`);
      const warnings = out.diagnostics.filter((d) => d.severity === "warning").map((d) => `${d.line ? `line ${d.line}: ` : ""}${d.message}`);
      if (!out.ok || !out.mesh || out.mesh.indices.length === 0) return { rendered: false as const, errors: errors.length ? errors : ["nothing was rendered"], warnings };
      const mesh = out.mesh;
      const open = openEdgeCount(mesh);
      const print = opts.fdm ? checkPrintability(mesh, { settings: opts.settings, samples: 1500 }) : null;
      return { rendered: true as const, errors, warnings, size: boundsSize(bounds(mesh)).map((v) => round(v, 2)), volume: open === 0 ? round(volume(mesh), 1) : null, triangles: mesh.indices.length / 3, open, pieces: solidPieces(mesh).length, print };
    };
    const base = await run({});
    if (!base.rendered) throw new WorkspaceError(`The design doesn't render with its own values: ${base.errors.join("; ")}`);
    const baseKinds = new Set((base.print?.issues ?? []).map((i) => `${i.severity} ${i.kind}`));
    const results = [];
    for (const v of variants) {
      const r = await run(v.set);
      if (!r.rendered) {
        results.push({ label: v.label, verdict: "fails", errors: r.errors.slice(0, 3) });
        continue;
      }
      const problems: string[] = [];
      const opened = r.open > 0 && base.open === 0;
      if (r.pieces !== base.pieces) problems.push(r.pieces > base.pieces ? `it comes apart: ${r.pieces} pieces instead of ${base.pieces}` : `pieces join up: ${r.pieces} instead of ${base.pieces}`);
      const fresh = (r.print?.issues ?? []).filter((i) => !baseKinds.has(`${i.severity} ${i.kind}`));
      const newWarnings = r.warnings.filter((w) => !base.warnings.includes(w));
      const same = r.triangles === base.triangles && r.volume === base.volume && JSON.stringify(r.size) === JSON.stringify(base.size);
      const verdict = r.errors.length ? "fails" : problems.length ? "breaks the part" : fresh.some((i) => i.severity === "error") ? "won't print" : opened ? "not closed" : fresh.length ? "print warnings" : newWarnings.length ? "OpenSCAD warnings" : same && Object.keys(v.set).length === 1 ? "no effect at the other values" : "ok";
      results.push({
        label: v.label,
        verdict,
        size: r.size,
        ...(r.errors.length ? { errors: r.errors.slice(0, 3) } : {}),
        ...(problems.length ? { problems } : {}),
        ...(opened ? { open: `${r.open} open edges: geometry that doesn't quite join (slicers close small gaps)` } : {}),
        ...(fresh.length ? { print: dedupe(fresh).slice(0, 3).map((i) => ({ severity: i.severity, kind: i.kind, message: i.message, ...(i.min ? { min: i.min, max: i.max } : {}) })) } : {}),
        ...(newWarnings.length ? { warnings: newWarnings.slice(0, 3) } : {}),
      });
    }
    const bad = results.filter((r) => r.verdict !== "ok");
    return {
      summary: bad.length ? `${bad.length} of ${results.length} variants need a look: ${[...new Set(bad.map((r) => r.verdict))].join(", ")}.` : `All ${results.length} variants render as well as the file's own values.`,
      baseline: { size: base.size, volume: base.volume, pieces: base.pieces, ...(base.open ? { open: `${base.open} open edges` } : {}), ...(base.print ? { fdm: base.print.ok ? (baseKinds.size ? `prints, with ${[...baseKinds].join(", ")}` : "prints") : `won't print: ${[...baseKinds].join(", ")}` } : {}) },
      renders: results.length + 1,
      seconds: round((performance.now() - started) / 1000, 1),
      results: results.map((r) => (r.verdict === "ok" && "size" in r ? { label: r.label, verdict: r.verdict, size: r.size } : r)),
      ...(notChecked.length ? { notChecked } : {}),
    };
  }

  /**
   * The room between parts: the pieces of the last render (a print-in-place mechanism), the model and the target (a part made to fit a given one), or the top-level statements on `parts` lines of the main file, each rendered on its own in place (an assembly — a union would merge parts that overlap). Per pair: the smallest gap and where, the overlap if they interfere, the spots tighter than minGap with the code that made them, and a cut view to look at each.
   */
  async clearance(opts: { parts?: number[]; project?: Project; target?: boolean; minGap?: number; signal?: AbortSignal } = {}) {
    const minGap = opts.minGap ?? 0.3;
    type Part = { label: string; mesh: Mesh; codeAt: (tri: number) => ReturnType<Workspace["siteRef"]> | null };
    const partsOf = async (): Promise<{ between: string; parts: Part[] }> => {
      if (opts.parts?.length) {
        const project = opts.project ?? this.model?.project;
        if (!project) throw new WorkspaceError("Render first: parts are statements of the main file.");
        const src = project.files[project.main];
        const parts: Part[] = [];
        for (const line of opts.parts) {
          const iso = isolateStatement(src, line);
          if (!iso) throw new WorkspaceError(`No top-level statement starts on line ${line}. Parts there are: ${topStatements(src).map((t) => `${t.line} (${t.snippet})`).join(", ") || "none"}.`);
          const out = await renderProject(this.engine, { ...project, files: { ...project.files, [project.main]: iso.src } }, { signal: opts.signal });
          if (!out.ok || !out.mesh?.indices.length) throw new WorkspaceError(`Line ${line} (${iso.snippet}) renders nothing on its own: ${out.diagnostics.filter((d) => d.severity === "error").map((d) => d.message).join("; ") || "no geometry"}.`);
          parts.push({ label: `line ${line}: ${iso.snippet}`, mesh: out.mesh, codeAt: (f) => (out.triTags?.[f] ? this.siteRef(out.triTags[f], out) : null) });
        }
        return { between: `the statements on lines ${opts.parts.join(", ")}, each rendered on its own`, parts };
      }
      const model = this.requireModel();
      const mesh = model.output.mesh!;
      const tags = model.output.triTags!;
      const codeOfTri = (f: number) => (tags[f] ? this.siteRef(tags[f]) : null);
      if (opts.target) {
        const target = this.requireTarget();
        return { between: "the model and the target", parts: [{ label: "the model", mesh, codeAt: codeOfTri }, { label: "the target", mesh: target.mesh, codeAt: () => null }] };
      }
      const pieces = splitPieces(mesh, (model.adjacency ??= meshAdjacency(mesh)));
      if (pieces.length < 2) throw new WorkspaceError(`The render is one piece. To measure the room between parts, give parts (the lines of the top-level statements to render on their own${this.model ? `: ${topStatements(model.project.files[model.project.main]).map((t) => t.line).join(", ")}` : ""}) or target: true (the model against the target).`);
      const parts = pieces.map((p, i) => {
        const count = new Map<number, number>();
        for (const f of p.tris) if (tags[f]) count.set(tags[f], (count.get(tags[f]) ?? 0) + 1);
        const top = [...count.entries()].sort((x, y) => y[1] - x[1])[0];
        const ref = top ? this.siteRef(top[0]) : null;
        return { label: `piece ${i + 1}${ref && "line" in ref ? ` (line ${ref.line}: ${ref.call})` : ""}`, mesh: p.mesh, codeAt: (f: number) => codeOfTri(p.tris[f]) };
      });
      return { between: `the ${pieces.length} separate pieces of the render`, parts };
    };
    const { between, parts } = await partsOf();
    this.lastParts = { parts: parts.map((p) => ({ label: p.label, mesh: p.mesh })), render: this.model?.output.mesh ?? null };
    const boxes = parts.map((p) => bounds(p.mesh));
    const pairs: ({ a: string; b: string; verdict: string } & Record<string, unknown>)[] = [];
    let apart = 0;
    for (let i = 0; i < parts.length; i++) {
      for (let j = i + 1; j < parts.length; j++) {
        // Parts further apart than a fit could matter are only counted.
        const [a, b] = [boxes[i], boxes[j]];
        const gapBox = Math.max(0, ...[0, 1, 2].map((d) => Math.max(a.min[d] - b.max[d], b.min[d] - a.max[d])));
        if (gapBox > Math.max(5, 10 * minGap)) {
          apart++;
          continue;
        }
        const c: Clearance = clearanceBetween(parts[i].mesh, parts[j].mesh, { minGap });
        const verdict = c.overlap && (c.overlap.depth > 0.01 || (c.overlap.volume ?? 0) > 0.01) ? "interfere" : c.closest < 0.1 ? "will fuse" : c.closest < minGap ? "tight" : "clear";
        const spot = c.overlap ? c.overlap.at : c.at;
        const dir: Vec3 = c.overlap ? [1, 0, 0] : [c.to[0] - c.at[0], c.to[1] - c.at[1], c.to[2] - c.at[2]];
        pairs.push({
          a: parts[i].label,
          b: parts[j].label,
          verdict,
          closest: c.closest,
          at: c.at,
          to: c.to,
          ...(c.overlap ? { overlap: c.overlap } : {}),
          ...(c.tight.length
            ? {
                tight: c.tight.slice(0, 5).map((t) => {
                  const code = parts[i].codeAt(t.tri);
                  return { gap: t.gap, at: t.at, to: t.to, min: t.min, max: t.max, area: t.area, ...(code ? { code } : {}), view: viewThrough(t.at, [t.to[0] - t.at[0], t.to[1] - t.at[1], t.to[2] - t.at[2]], Math.max(3, 20 * t.gap)) };
                }),
              }
            : {}),
          view: viewThrough(spot, dir, Math.max(4, 25 * Math.max(c.closest, c.overlap?.depth ?? 0))),
        });
      }
    }
    const worst = ["interfere", "will fuse", "tight", "clear"].find((v) => pairs.some((p) => p.verdict === v));
    return {
      between,
      minGap,
      summary: pairs.length === 0 ? "No parts are near each other." : `${pairs.length} pair${pairs.length === 1 ? "" : "s"} near each other: ${["interfere", "will fuse", "tight", "clear"].filter((v) => pairs.some((p) => p.verdict === v)).map((v) => `${pairs.filter((p) => p.verdict === v).length} ${v}`).join(", ")}.${worst === "clear" ? "" : " Each comes with a cut view to look at it."}`,
      pairs,
      ...(apart ? { apart: `${apart} pair${apart === 1 ? "" : "s"} further apart than a fit matters` } : {}),
    };
  }

  /** A change to the notes in the code, as the new text of the file it is in — nothing is written here. done closes an open note or question, adding what was done; ask puts a new question (with the next free number) above the code that made the surface at a point, or at the top of the main file for one on the target. */
  noteEdit(opts: { action: "done"; id: number; text: string } | { action: "ask"; text: string; at: Vec3; on?: "model" | "target"; element?: NoteElement }): { file: string; before: string; after: string; id: number; comment: string } {
    const src = this.noteSource;
    if (!src) throw new WorkspaceError("Render first: notes are read from the code of the last render.");
    if (!opts.text.trim()) throw new WorkspaceError(opts.action === "done" ? "Say what you did (text)." : "Write the question (text).");
    const files = src.project.files;
    if (opts.action === "done") {
      const note = src.list.find((n) => n.pin === opts.id && n.kind !== "done");
      if (!note) {
        const open = src.list.filter((n) => n.kind === "note" || n.kind === "ask").map((n) => n.pin);
        throw new WorkspaceError(`There is no open note or question ${opts.id}. Open: ${open.join(", ") || "none"}.`);
      }
      const before = files[note.file];
      const after = closeNote(before, note, opts.text);
      // Only the comment's range changed: its new end is the old one moved by the change in length.
      return { file: note.file, before, after, id: opts.id, comment: after.slice(note.start, note.end + after.length - before.length) };
    }
    if (src.edited) throw new WorkspaceError("The code changed since the last render (a note edit): render again before asking, so the question goes above the right code.");
    const id = nextNoteId(files);
    const at = roundVec(opts.at, 2) as Vec3;
    const fields = { kind: "ask" as const, id, locations: [{ element: opts.element ?? ("face" as NoteElement), at }], text: opts.text };
    const onTarget = (opts.on ?? "model") === "target";
    let file: string, result: { src: string; start: number };
    if (onTarget) {
      if (!this.target) throw new WorkspaceError("No target is open to ask about.");
      file = src.project.main;
      result = insertTargetNote(files[file], fields);
    } else {
      const output = src.output;
      if (!output.ok || !output.mesh) throw new WorkspaceError("The last render failed: a question is written next to the code that made the surface, so render first.");
      const hit = (this.model!.query ??= new SurfaceQuery(output.mesh)).closest(...opts.at);
      const tag = hit ? output.triTags![hit.tri] : 0;
      const site = tag ? output.tags[tag - 1] : undefined;
      const call = site ? output.trace?.result.parsed[site.file]?.calls.find((c) => c.nameStart === site.nameStart) : undefined;
      if (!site || !call) throw new WorkspaceError(output.traceNote ?? "The surface there cannot be traced to a line of code, so there is nowhere to write the question.");
      file = site.file;
      result = insertNoteAbove(files[file], call, fields);
    }
    const lineEnd = result.src.indexOf("\n", result.start);
    return { file, before: files[file], after: result.src, id, comment: result.src.slice(result.start, lineEnd < 0 ? undefined : lineEnd) };
  }

  /** Take an edit noteEdit made, once it is written: the notes are read again from the new text, so another one can be closed before the next render. */
  applyNoteEdit(edit: { file: string; after: string }) {
    if (!this.noteSource) return;
    const files = { ...this.noteSource.project.files, [edit.file]: edit.after };
    this.noteSource = { ...this.noteSource, project: { ...this.noteSource.project, files }, list: collectNotes(files).notes, edited: true };
  }

  /** What is at a point of the model or the target: the face there as a shape (or the nearest edge or corner), the code that made it, and on a face the material behind it and the empty space in front of it. */
  inspect(opts: { point: Vec3; on?: "model" | "target"; element?: "face" | "edge" | "corner" }) {
    const on = opts.on ?? (this.model?.output.mesh ? "model" : "target");
    const geom = on === "target" ? this.requireTarget() : this.requireModel();
    const element = opts.element ?? "face";
    const place = this.withPlaceContext(this.model?.output.mesh ? this.model : null, "nothing is rendered", this.model?.output.traceNote, (ctx) => describeAt(opts.point, element, on === "target", ctx));
    const mesh = on === "target" ? this.target!.mesh : this.model!.output.mesh!;
    const query = (geom.query ??= new SurfaceQuery(mesh));
    const hit = query.closest(...opts.point);
    if (!hit) throw new WorkspaceError(`The ${on} is empty.`);
    const out: Record<string, unknown> = { on, point: opts.point, distance: round(hit.distance), ...place };
    if (element === "face") {
      const normals = (geom.adjacency ??= meshAdjacency(mesh)).normals;
      const n: Vec3 = [normals[3 * hit.tri], normals[3 * hit.tri + 1], normals[3 * hit.tri + 2]];
      out.normal = roundVec(n);
      Object.assign(out, wallAt(query, hit.point, n));
    }
    return out;
  }

  /** Run `fn` with the render and the target as notes see them, and keep the search structures it builds for the next call. */
  private withPlaceContext<T>(model: ModelState | null, noModel: string, traceNote: string | undefined, fn: (ctx: PlaceContext) => T): T {
    const output = model?.output;
    const geometry: NoteModel | null = model && output?.mesh ? { mesh: output.mesh, triTags: output.triTags!, sites: output.tags, query: model.query, adjacency: model.adjacency, topology: model.topology } : null;
    const result = fn({ model: geometry, target: this.target, noModel, traceNote });
    if (model && geometry) {
      model.query = geometry.query;
      model.adjacency = geometry.adjacency;
      model.topology = geometry.topology;
    }
    return result;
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

/** The min and max corners of a 2D loop, for reading a polygon's size without its points. */
function extent(points: [number, number][]): { min: number[]; max: number[] } {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return { min: roundVec([Math.min(...xs), Math.min(...ys)]), max: roundVec([Math.max(...xs), Math.max(...ys)]) };
}

function clampInt(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Math.round(v)));
}

const DONE_GREY: RGB = [0.62, 0.64, 0.68];

/** The first of each repeated message (the same problem at four corners), with how many there are. */
function dedupe(issues: PrintIssue[]): PrintIssue[] {
  const seen = new Map<string, { issue: PrintIssue; n: number }>();
  for (const i of issues) {
    const e = seen.get(i.message);
    if (e) e.n++;
    else seen.set(i.message, { issue: i, n: 1 });
  }
  return [...seen.values()].map(({ issue, n }) => (n > 1 ? { ...issue, message: `${issue.message} (${n} like it)` } : issue));
}

function colorOfNote(n: PlacedNote): RGB {
  return n.kind === "done" ? DONE_GREY : noteColor(n.id);
}

/** Distinct colours for the cut faces of pieces whose surfaces give none (a plain or colour-mapped model). */
const PIECE_COLORS: RGB[] = [[0.55, 0.63, 0.8], [0.84, 0.72, 0.42], [0.52, 0.76, 0.58], [0.84, 0.54, 0.6], [0.66, 0.58, 0.82], [0.48, 0.76, 0.8]];

/** The colour of the cut face of each solid piece, per triangle of the layer (through `sourceTri` for a refined one): the piece's most common surface colour by area, or a colour of its own. */
function capColorsFor(mesh: Mesh, adjacency: MeshAdjacency, colorOf: ((f: number) => RGB) | null, sourceTri?: Uint32Array): Float32Array {
  const all = Array.from({ length: mesh.indices.length / 3 }, (_, f) => f);
  const perTri = new Float32Array(all.length * 3);
  connectedPieces(adjacency, all).forEach((tris, i) => {
    let color = PIECE_COLORS[i % PIECE_COLORS.length];
    if (colorOf) {
      const weight = new Map<string, { c: RGB; w: number }>();
      for (const f of tris) {
        const c = colorOf(f);
        const k = c.join();
        const e = weight.get(k) ?? { c, w: 0 };
        e.w += adjacency.areas[f];
        weight.set(k, e);
      }
      color = [...weight.values()].reduce((x, y) => (y.w > x.w ? y : x)).c;
    }
    for (const f of tris) perTri.set(color, 3 * f);
  });
  if (!sourceTri) return perTri;
  const out = new Float32Array(sourceTri.length * 3);
  sourceTri.forEach((f, i) => out.set(perTri.subarray(3 * f, 3 * f + 3), 3 * i));
  return out;
}

/** A view to look at a spot between two parts: cut through it along the axis most across the gap (so the cut shows the gap), zoomed round it. */
function viewThrough(at: Vec3, gapDir: Vec3, radius: number): { model: "parts"; cut: { axis: "x" | "y" | "z"; at: number }; focus: { center: Vec3; radius: number } } {
  const len = Math.hypot(...gapDir) || 1;
  const across = [0, 1, 2].reduce((best, d) => (Math.abs(gapDir[d]) / len < Math.abs(gapDir[best]) / len ? d : best), 0);
  return { model: "parts", cut: { axis: "xyz"[across] as "x" | "y" | "z", at: Math.round(at[across] * 1000) / 1000 }, focus: { center: at, radius: Math.round(radius * 10) / 10 } };
}

/** A cut as a plane: a point on it and the normal pointing to the side that is cut away. */
function cutPlane(cut: { axis: "x" | "y" | "z"; at: number; keep?: "below" | "above" } | { origin: Vec3; normal: Vec3 }): { origin: Vec3; normal: Vec3 } {
  if ("axis" in cut) {
    const d = "xyz".indexOf(cut.axis);
    const normal: Vec3 = [0, 0, 0];
    normal[d] = (cut.keep ?? "below") === "below" ? 1 : -1;
    const origin: Vec3 = [0, 0, 0];
    origin[d] = cut.at;
    return { origin, normal };
  }
  const len = Math.hypot(...cut.normal);
  if (!(len > 0)) throw new WorkspaceError("The cut's normal must not be [0, 0, 0].");
  return { origin: cut.origin, normal: cut.normal.map((v) => v / len) as Vec3 };
}

function normalize3(v: Vec3): Vec3 {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** A layer's tint from a per-triangle mask of the mesh, mapped onto a refined colour-map mesh by `sourceTri` when given. */
function tintFor(mask: Uint8Array | null, colors: RGB[], sourceTri?: Uint32Array): Pick<Layer, "tint"> {
  if (!mask) return {};
  return { tint: { tris: sourceTri ? Uint8Array.from(sourceTri, (f) => mask[f]) : mask, colors } };
}

/** A warning when the model and the target hardly overlap: then every number compare gives is about placement, not shape. */
function boundsApart(t: Bounds, m: Bounds): string | null {
  // Padded a little so a flat part still has a volume to overlap.
  const pad = 0.01 * Math.max(Math.hypot(...boundsSize(t)), Math.hypot(...boundsSize(m)));
  let shared = 1, vt = 1, vm = 1;
  for (let d = 0; d < 3; d++) {
    shared *= Math.max(0, Math.min(t.max[d], m.max[d]) - Math.max(t.min[d], m.min[d]) + 2 * pad);
    vt *= t.max[d] - t.min[d] + 2 * pad;
    vm *= m.max[d] - m.min[d] + 2 * pad;
  }
  if (shared >= 0.5 * Math.min(vt, vm)) return null;
  return `The model and the target hardly overlap (target ${fmtBounds(t)}, model ${fmtBounds(m)}), so these numbers measure where the target sits, not its shape. Place it in the frame the code models in: open_target with place "bed" (centred on X/Y, standing on Z = 0), or translate/rotate.`;
}

function fmtBounds(b: Bounds): string {
  return `[${roundVec(b.min, 1).join(", ")}]–[${roundVec(b.max, 1).join(", ")}]`;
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
