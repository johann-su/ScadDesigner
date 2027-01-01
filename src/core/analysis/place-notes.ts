// Notes placed on geometry: where a note's pin stands on the render (or on the target), the face under it, and the code it is about. Shared by the MCP tools (workspace.ts) and the browser (analysis.worker.ts), so both put a note in the same place and describe it the same way.
//
// A note about code is pinned on what that code makes: at its point if it has one (which picks the copy when the code makes several), else in the middle of the largest piece. A note about no code, or one whose code makes no surface, is pinned by its point. A note on the target is pinned on the target mesh, with the model code nearest it. A note on an edge or a corner is pinned on the one nearest its point, and described with the faces that meet there and the code that made each.

import { bounds, boundsDiagonal, type Mesh } from "@/core/mesh/mesh";
import { SurfaceQuery } from "./surface";
import { connectedPieces, faceAt, fitFace, meshAdjacency, type FaceFit, type MeshAdjacency } from "./feature";
import { describeCorner, describeEdge, meshTopology, nearestCorner, nearestEdge, type EdgeShape, type MeshTopology } from "./topology";
import type { Note } from "@/core/scad/notes";
import type { SourceTag } from "@/core/scad/instrument";

export type Vec3 = [number, number, number];

/** A note from the code, placed on the geometry of the render it was read with. */
export interface PlacedNote {
  /** The number on its pin. */
  id: number;
  /** The file gave no number; this one is only for this render. */
  numbered?: false;
  kind: "note" | "ask" | "done";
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
  /** Pinned on an edge or a corner rather than a face. */
  element?: "edge" | "corner";
  /** The edge it is on: its shape, and the faces on either side with the code that made each. */
  edge?: EdgeShape & { faces: NoteSide[] };
  /** The corner it is on, and the faces that meet there. */
  corner?: { point: Vec3; summary: string; faces: NoteSide[] };
  warning?: string;
}

/** A face beside an edge or at a corner, and the code that made it (on the model). */
export interface NoteSide {
  summary: string;
  code?: { file: string; line: number; call: string; inModule?: string };
}

/** The render to place notes on. query and adjacency are built on first use and kept here for the next call. */
export interface NoteModel {
  mesh: Mesh;
  /** Source tag per triangle. */
  triTags: Uint32Array;
  /** The render's source sites, tag − 1 → site. */
  sites: readonly SourceTag[];
  query?: SurfaceQuery;
  adjacency?: MeshAdjacency;
  topology?: MeshTopology;
}

export interface NoteTargetMesh {
  mesh: Mesh;
  query?: SurfaceQuery;
  adjacency?: MeshAdjacency;
  topology?: MeshTopology;
}

export interface PlaceContext {
  model: NoteModel | null;
  target: NoteTargetMesh | null;
  /** Why there is no model, when there is none ("the render failed"). */
  noModel?: string;
  /** Why the code's tags are missing, for a note whose owner could not be traced. */
  traceNote?: string;
}

/** Place one note. `ownerTags` are the tags the code below it makes (TraceIndex.tagsAt at its owner), null when there is no owner or the render was not traced. */
export function placeNote(n: Note, ownerTags: number[] | null, ctx: PlaceContext): PlacedNote {
  const onFace = placeOnFace(n, ownerTags, ctx);
  return n.element === "face" ? onFace : placeOnEdgeOrCorner(onFace, n, ownerTags, ctx);
}

/** A note on an edge or a corner: the one nearest its point, with the faces that meet there. Falls back to the face it was placed on where there is none to find. */
function placeOnEdgeOrCorner(base: PlacedNote, n: Note, ownerTags: number[] | null, ctx: PlaceContext): PlacedNote {
  const element = n.element as "edge" | "corner";
  const join = (...w: (string | undefined)[]) => w.filter(Boolean).join(" ") || undefined;
  const onFace = (why: string): PlacedNote => ({ ...base, element, warning: join(base.warning, `${why}; pinned on the face there.`) });
  const geom = n.onTarget ? ctx.target : ctx.model;
  if (!geom) return { ...base, element };
  if (!n.at) return onFace(`A note on ${element === "edge" ? "an edge" : "a corner"} needs at [x, y, z] to say which`);
  const adj = (geom.adjacency ??= meshAdjacency(geom.mesh));
  const topo = (geom.topology ??= meshTopology(geom.mesh, adj));
  if (!topo.crisp) return onFace(`The ${n.onTarget ? "target" : "model"} has no clean edges (a scan, or a surface rounded all over)`);
  const tags = !n.onTarget && ctx.model ? ctx.model.triTags : null;
  const side = (face: number, tri: number): NoteSide => {
    if (face < 0) return { summary: "open: the mesh has a hole here" };
    const tag = tags && tri >= 0 ? tags[tri] : 0;
    const site = tag ? ctx.model!.sites[tag - 1] : undefined;
    return { summary: fitFace(geom.mesh, adj, topo.faces[face]).summary, ...(site ? { code: { file: site.file, line: site.line, call: site.snippet, ...(site.module ? { inModule: site.module } : {}) } } : {}) };
  };
  const reach = Math.max(1, 0.05 * boundsDiagonal(bounds(geom.mesh)));
  const warnings: string[] = [];
  const checkOwner = (sideTris: number[]) => {
    if (!tags || !n.owner || !ownerTags) return;
    if (!sideTris.some((t) => t >= 0 && ownerTags.includes(tags[t]))) warnings.push(`The code below it makes neither face of this ${element}: the code may have moved, or the note is above the wrong line.`);
  };
  const { surface: _surface, ...rest } = base;
  void _surface;
  if (element === "edge") {
    const hit = nearestEdge(geom.mesh, topo, n.at);
    if (!hit) return onFace("There is no edge here");
    const e = topo.edges[hit.edge];
    if (hit.distance > reach) warnings.push(`The nearest edge is ${round(hit.distance, 1)} mm from the note's point: the code may have moved, or the point is not on an edge.`);
    checkOwner(e.sideTris);
    return { ...rest, element, pin: roundVec(hit.point), edge: { ...describeEdge(geom.mesh, topo, hit.edge), faces: [side(e.faces[0], e.sideTris[0]), side(e.faces[1], e.sideTris[1])] }, warning: join(base.warning, ...warnings) };
  }
  const hit = nearestCorner(geom.mesh, topo, n.at);
  if (!hit) return onFace("There is no corner here");
  const c = topo.corners[hit.corner];
  if (hit.distance > reach) warnings.push(`The nearest corner is ${round(hit.distance, 1)} mm from the note's point: the code may have moved, or the point is not at a corner.`);
  checkOwner(c.tris);
  return { ...rest, element, pin: roundVec(hit.point), corner: { ...describeCorner(geom.mesh, topo, hit.corner), faces: c.faces.map((f, i) => side(f, c.tris[i])) }, warning: join(base.warning, ...warnings) };
}

function placeOnFace(n: Note, ownerTags: number[] | null, ctx: PlaceContext): PlacedNote {
  const out: PlacedNote = {
    id: n.pin,
    ...(n.id === null ? { numbered: false as const } : {}),
    kind: n.kind,
    file: n.file,
    line: n.line,
    text: n.text,
    ...(n.answer !== undefined ? { answer: n.answer } : {}),
    on: n.onTarget ? "target" : "model",
    ...(n.at ? { at: n.at } : {}),
  };
  const { model, target } = ctx;
  const reach = (mesh: Mesh) => Math.max(1, 0.05 * boundsDiagonal(bounds(mesh)));
  const nearestCode = (p: Vec3) => {
    if (!model) return undefined;
    const hit = (model.query ??= new SurfaceQuery(model.mesh)).closest(...p);
    const tag = hit ? model.triTags[hit.tri] : 0;
    const site = tag ? model.sites[tag - 1] : undefined;
    if (!hit || !site) return undefined;
    return { file: site.file, line: site.line, call: site.snippet, ...(site.module ? { inModule: site.module } : {}), found: "by its point" as const, distance: round(hit.distance, 2) };
  };

  if (n.onTarget) {
    if (!target) return { ...out, warning: "No target is open to pin it on." };
    if (!n.at) return { ...out, warning: "A note on the target needs at [x, y, z] to say where." };
    const hit = (target.query ??= new SurfaceQuery(target.mesh)).closest(...n.at)!;
    const code = nearestCode(hit.point);
    return {
      ...out,
      ...(code ? { code } : {}),
      pin: roundVec(hit.point),
      surface: surfaceOf(faceAt(target.mesh, (target.adjacency ??= meshAdjacency(target.mesh)), hit.tri)),
      ...(hit.distance > reach(target.mesh) ? { warning: `The target's surface is ${round(hit.distance, 1)} mm from where the note was pinned: the target may be placed differently from when it was written.` } : {}),
    };
  }

  const below = n.owner ? { file: n.file, line: n.owner.line, call: n.owner.snippet, ...(n.owner.module ? { inModule: n.owner.module } : {}), found: "below the note" as const } : undefined;
  if (!model) return { ...out, ...(below ? { code: below } : {}), warning: `Not placed: ${ctx.noModel ?? "nothing is rendered"}.` };
  const mesh = model.mesh;
  const tags = model.triTags;
  const adj = (model.adjacency ??= meshAdjacency(mesh));
  const sameTag = (tri: number) => (t: number) => tags[t] === tags[tri];
  const onPoint = (why: string): PlacedNote => {
    if (!n.at) return { ...out, ...(below ? { code: below } : {}), warning: `${why}; with at [x, y, z] it would be pinned there.` };
    const hit = (model.query ??= new SurfaceQuery(mesh)).closest(...n.at)!;
    const code = below ?? nearestCode(hit.point);
    return { ...out, ...(code ? { code } : {}), pin: roundVec(hit.point), surface: surfaceOf(faceAt(mesh, adj, hit.tri, sameTag(hit.tri))), warning: `${why}; pinned by its point.` };
  };
  if (!n.owner) return onPoint(`It is about no code (${n.unowned})`);
  if (!ownerTags) return onPoint(ctx.traceNote ?? "The render was not traced");
  const wanted = new Set(ownerTags);
  const tris: number[] = [];
  tags.forEach((t, f) => {
    if (wanted.has(t)) tris.push(f);
  });
  if (tris.length === 0) return onPoint("The code below it makes no surface in the render (cut away, or hidden by % or *)");

  const pieces = connectedPieces(adj, tris);
  const candidates = n.at ? tris : pieces.reduce((best, p) => (pieceArea(adj, p) > pieceArea(adj, best) ? p : best));
  const aim: Vec3 = n.at ?? areaCentroid(mesh, adj, candidates);
  const sub = new SurfaceQuery({ positions: mesh.positions, indices: Uint32Array.from(candidates.flatMap((f) => [mesh.indices[3 * f], mesh.indices[3 * f + 1], mesh.indices[3 * f + 2]])) });
  const hit = sub.closest(...aim)!;
  const tri = candidates[hit.tri];
  const warnings: string[] = [];
  if (n.at && hit.distance > reach(mesh)) warnings.push(`What the code below it makes is ${round(hit.distance, 1)} mm from the note's point: the code may have moved, the note may be above the wrong line, or the point is not on the surface it is about.`);
  if (!n.at && pieces.length > 1) warnings.push(`${pieces.length} separate pieces are traced to the code below it; without at [x, y, z] the note is pinned on the largest.`);
  return {
    ...out,
    code: below!,
    pin: roundVec(hit.point),
    surface: surfaceOf(faceAt(mesh, adj, tri, sameTag(tri))),
    ...(pieces.length > 1 ? { pieces: pieces.length } : {}),
    ...(warnings.length ? { warning: warnings.join(" ") } : {}),
  };
}

function surfaceOf(fit: FaceFit): PlacedNote["surface"] {
  const { triangles: _t, ...rest } = fit;
  void _t;
  return rest as PlacedNote["surface"];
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
  if (total > 0) return [c[0] / total, c[1] / total, c[2] / total];
  const v = mesh.indices[3 * tris[0]];
  return [mesh.positions[3 * v], mesh.positions[3 * v + 1], mesh.positions[3 * v + 2]];
}

function round(v: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f + 0;
}

function roundVec(v: ArrayLike<number>): Vec3 {
  return [round(v[0]), round(v[1]), round(v[2])];
}
