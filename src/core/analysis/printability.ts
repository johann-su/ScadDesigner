// Will it print, standing the way it is modelled (on its lowest point, at Z = min)? The checks a slicer's preview would show and a person learns from failed prints: a mesh that isn't closed, a part bigger than the printer, pieces that start in mid-air, too little contact with the bed, overhangs past what prints without support (and flat ceilings short enough to bridge), and walls thinner than the nozzle can lay down. Each problem comes with where it is and the triangles it covers, so the caller can name the code that made it and frame it in a picture.
//
// Thickness is measured along the surface normal by casting a ray into the material (measure.ts), at points spread evenly over the surface; a vertical wall is judged against extrusion lines (the nozzle), a horizontal skin against layers.

import { bounds, boundsSize, openEdgeCount, type Mesh } from "@/core/mesh/mesh";
import { connectedPieces, meshAdjacency, type MeshAdjacency } from "./feature";
import { sampleSurface } from "./sample";
import { SurfaceQuery } from "./surface";

export type Vec3 = [number, number, number];

export interface PrintSettings {
  /** The printer's build volume, mm. */
  buildVolume: Vec3;
  nozzle: number;
  layerHeight: number;
  /** Steepest overhang that prints without support, degrees from vertical. */
  maxOverhangDeg: number;
  /** Thinnest vertical wall worth printing: two extrusion lines. */
  minWall: number;
  /** Longest flat ceiling printed as a bridge without support. */
  maxBridge: number;
}

export const DEFAULT_PRINT: PrintSettings = { buildVolume: [220, 220, 250], nozzle: 0.4, layerHeight: 0.2, maxOverhangDeg: 45, minWall: 0.8, maxBridge: 10 };

export type IssueKind = "open" | "too-big" | "floating" | "cavity" | "small-contact" | "overhang" | "bridge" | "thin-wall";

export interface PrintIssue {
  severity: "error" | "warning" | "info";
  kind: IssueKind;
  message: string;
  /** A point on it. */
  at?: Vec3;
  min?: Vec3;
  max?: Vec3;
  area?: number;
  /** The triangles it covers. */
  tris?: number[];
}

export interface PrintReport {
  /** No errors. */
  ok: boolean;
  settings: PrintSettings;
  size: Vec3;
  /** Height of the bed: the lowest point. */
  bedZ: number;
  /** Area touching the bed, mm². */
  contactArea: number;
  pieces: number;
  issues: PrintIssue[];
}

const ORDER = { error: 0, warning: 1, info: 2 } as const;

export function checkPrintability(mesh: Mesh, opts: { settings?: Partial<PrintSettings>; adjacency?: MeshAdjacency; query?: SurfaceQuery; samples?: number } = {}): PrintReport {
  const s: PrintSettings = { ...DEFAULT_PRINT, ...opts.settings };
  const b = bounds(mesh);
  const size = boundsSize(b) as Vec3;
  const bedZ = b.min[2];
  const adj = opts.adjacency ?? meshAdjacency(mesh);
  const pos = mesh.positions;
  const idx = mesh.indices;
  const triCount = idx.length / 3;
  const issues: PrintIssue[] = [];
  const onBed = (f: number) => [0, 1, 2].every((k) => pos[3 * idx[3 * f + k] + 2] <= bedZ + 1e-3);

  const open = openEdgeCount(mesh);
  if (open > 0) {
    // The triangles along the holes: where they are, and (for the caller) the code that made them.
    const rim = Array.from({ length: triCount }, (_, f) => f).filter((f) => adj.neighbours[3 * f] < 0 || adj.neighbours[3 * f + 1] < 0 || adj.neighbours[3 * f + 2] < 0);
    const rb = rim.length ? trisBounds(mesh, rim) : null;
    issues.push({ severity: "error", kind: "open", message: `The mesh is not closed (${open} open edges${rb ? `, between (${rb.min.map((v) => fmt(v)).join(", ")}) and (${rb.max.map((v) => fmt(v)).join(", ")})` : ""}): a slicer may fill it wrongly or refuse it.`, ...(rb ? { at: pointOn(mesh, adj, rim), min: rb.min, max: rb.max, tris: rim } : {}) });
  }

  const [bx, by, bz] = s.buildVolume;
  const fitsFlat = (size[0] <= bx && size[1] <= by) || (size[0] <= by && size[1] <= bx);
  if (!fitsFlat || size[2] > bz) issues.push({ severity: "error", kind: "too-big", message: `${fmt(size[0])} × ${fmt(size[1])} × ${fmt(size[2])} mm doesn't fit the ${bx} × ${by} × ${bz} mm build volume.`, min: vec(b.min), max: vec(b.max) });

  // Shells: a solid piece (outward, positive volume) starts on the bed or in the air; a sealed void inside one (facing in, negative volume) is a cavity.
  const all = Array.from({ length: triCount }, (_, f) => f);
  const shells = connectedPieces(adj, all).map((tris) => ({ tris, volume: signedVolume(mesh, tris) }));
  const pieces = shells.filter((sh) => sh.volume > 0.01).map((sh) => sh.tris);
  // A shell with no volume to speak of is a stray sliver, not a part: slicers drop it, but it marks a place where the geometry doesn't quite join.
  for (const sliver of shells.filter((sh) => Math.abs(sh.volume) <= 0.01).map((sh) => sh.tris)) {
    const sb = trisBounds(mesh, sliver);
    const extent = Math.max(...[0, 1, 2].map((d) => sb.max[d] - sb.min[d]));
    issues.push({ severity: "info", kind: "floating", message: `A stray sliver of geometry (${fmt(extent, 2)} mm, no volume) at z = ${fmt(sb.min[2], 2)}: slicers drop it, but it marks a place where the geometry doesn't quite join.`, at: pointOn(mesh, adj, sliver), min: sb.min, max: sb.max, tris: sliver });
  }
  for (const cavity of shells.filter((sh) => sh.volume < -0.01).map((sh) => sh.tris)) {
    const cb = trisBounds(mesh, cavity);
    issues.push({ severity: "info", kind: "cavity", message: `A sealed cavity inside the part (${fmt(cb.max[0] - cb.min[0])} × ${fmt(cb.max[1] - cb.min[1])} × ${fmt(cb.max[2] - cb.min[2])} mm): prints as a void, with its ceiling bridged; fine unless it was meant to be open or solid.`, at: pointOn(mesh, adj, cavity), min: cb.min, max: cb.max, area: round(area(adj, cavity), 1), tris: cavity });
  }
  let contactArea = 0;
  for (const piece of pieces) {
    const pb = trisBounds(mesh, piece);
    const contact = piece.reduce((a, f) => a + (onBed(f) && adj.normals[3 * f + 2] < -0.999 ? adj.areas[f] : 0), 0);
    contactArea += contact;
    if (pb.min[2] > bedZ + s.layerHeight / 2) {
      issues.push({ severity: "error", kind: "floating", message: `A piece starts in mid-air, ${fmt(pb.min[2] - bedZ)} mm above the bed: it needs support under all of it, or joining to the part below.`, at: pointOn(mesh, adj, piece), min: pb.min, max: pb.max, area: area(adj, piece), tris: piece });
    } else if (contact < 20) {
      issues.push({
        severity: "warning",
        kind: "small-contact",
        message: contact < 0.01 ? "It rests on an edge or a point, not a face: give it a flat base, or turn it onto one." : `It touches the bed over only ${fmt(contact)} mm²: it may come loose. A flat base, a brim or another orientation helps.`,
        at: pointOn(mesh, adj, piece.filter(onBed).length ? piece.filter(onBed) : piece),
        min: pb.min,
        max: pb.max,
      });
    }
  }
  if (pieces.length > 1) issues.push({ severity: "info", kind: "floating", message: `${pieces.length} separate pieces: each prints on its own (fine for a plate of parts; not if they were meant to be one).` });

  // Overhangs: faces facing down more steeply than the limit, off the bed. Exactly the limit (a 45° chamfer) prints.
  const limit = -Math.sin((s.maxOverhangDeg * Math.PI) / 180) - 1e-3;
  const over = all.filter((f) => adj.normals[3 * f + 2] < limit && !onBed(f));
  for (const region of connectedPieces(adj, over)) {
    const a = area(adj, region);
    if (a < 2) continue;
    const rb = trisBounds(mesh, region);
    // How wide it is across: the smaller side of its box, or its area over its length when that is less — a thin diagonal strip or a ring round a post has a wide box but is narrow.
    const dx = rb.max[0] - rb.min[0], dy = rb.max[1] - rb.min[1];
    const span = Math.min(dx, dy, a / Math.max(dx, dy, 1e-9));
    const flat = region.every((f) => adj.normals[3 * f + 2] < -0.985);
    const worst = Math.max(...region.map((f) => (Math.asin(Math.min(1, -adj.normals[3 * f + 2])) * 180) / Math.PI));
    const height = fmt(rb.min[2] - bedZ);
    const where = { at: pointOn(mesh, adj, region), min: rb.min, max: rb.max, area: round(a, 1), tris: region };
    if (flat && span <= s.maxBridge) {
      issues.push({ severity: "info", kind: "bridge", message: `A flat ceiling ${fmt(span)} mm across, ${height} mm up: bridged without support if it is held at both ends.`, ...where });
    } else if (span <= 6) {
      issues.push({ severity: "info", kind: "overhang", message: `A small overhang (${fmt(worst, 0)}° from vertical, ${fmt(span)} mm across, ${height} mm up), such as the top of a small horizontal hole: usually prints with a little sag.`, ...where });
    } else {
      issues.push({ severity: "warning", kind: "overhang", message: `An overhang of ${fmt(a, 0)} mm² at up to ${fmt(worst, 0)}° from vertical, ${height} mm up: it needs support, a 45° chamfer under it, or another orientation.`, ...where });
    }
  }

  // Thin walls, at points spread over the surface.
  const query = opts.query ?? new SurfaceQuery(mesh);
  const total = adj.areas.reduce((x, y) => x + y, 0);
  const count = opts.samples ?? Math.round(Math.min(6000, Math.max(1500, total / 2)));
  const samples = sampleSurface(mesh, count, 7);
  const thin = new Map<number, number>();
  for (let i = 0; i < samples.tris.length; i++) {
    const f = samples.tris[i];
    const n: Vec3 = [adj.normals[3 * f], adj.normals[3 * f + 1], adj.normals[3 * f + 2]];
    const p: Vec3 = [samples.points[3 * i], samples.points[3 * i + 1], samples.points[3 * i + 2]];
    const leave = query.rayHits(p, [-n[0], -n[1], -n[2]]).find((h) => h.t > 1e-3 && h.enter === -1);
    if (!leave) continue;
    // A thin wall has its other side roughly parallel. Near the tip of an acute edge (a wedge) every ray is short, but the far side leans away: that tip is no wall.
    const back = adj.normals[3 * leave.tri] * n[0] + adj.normals[3 * leave.tri + 1] * n[1] + adj.normals[3 * leave.tri + 2] * n[2];
    if (back > -0.866) continue;
    const horizontal = Math.abs(n[2]) > 0.7;
    if (leave.t < (horizontal ? 2 * s.layerHeight : s.minWall)) thin.set(f, Math.min(thin.get(f) ?? Infinity, leave.t));
  }
  for (const region of mergeNear(mesh, connectedPieces(adj, [...thin.keys()]), s.minWall)) {
    const a = area(adj, region);
    if (a < 0.5) continue;
    const least = Math.min(...region.map((f) => thin.get(f) ?? Infinity));
    const horizontal = region.filter((f) => Math.abs(adj.normals[3 * f + 2]) > 0.7).length > region.length / 2;
    const rb = trisBounds(mesh, region);
    const where = { at: pointOn(mesh, adj, region), min: rb.min, max: rb.max, area: round(a, 1), tris: region };
    if (horizontal) {
      const layers = least / s.layerHeight;
      issues.push({ severity: layers < 1 ? "error" : "warning", kind: "thin-wall", message: `A skin ${fmt(least, 2)} mm thick (${fmt(layers, 1)} layers of ${s.layerHeight} mm)${layers < 1 ? ": thinner than one layer, it won't print" : ": it prints, but weak"}.`, ...where });
    } else {
      issues.push({ severity: least < s.nozzle ? "error" : "warning", kind: "thin-wall", message: `A wall ${fmt(least, 2)} mm thick${least < s.nozzle ? `: thinner than one ${s.nozzle} mm line, the slicer drops it` : `: under two ${s.nozzle} mm lines (${s.minWall} mm), it prints weak or with gaps`}.`, ...where });
    }
  }

  issues.sort((x, y) => ORDER[x.severity] - ORDER[y.severity] || (y.area ?? 0) - (x.area ?? 0));
  return { ok: !issues.some((i) => i.severity === "error"), settings: s, size: vec(size), bedZ: round(bedZ, 3), contactArea: round(contactArea, 1), pieces: pieces.length, issues };
}

/** Regions within `gap` of each other as one: the two faces of one thin wall are one problem, not two. */
function mergeNear(mesh: Mesh, regions: number[][], gap: number): number[][] {
  const boxes = regions.map((r) => trisBounds(mesh, r));
  const parent = regions.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < regions.length; i++) {
    for (let j = i + 1; j < regions.length; j++) {
      const [a, b] = [boxes[i], boxes[j]];
      if ([0, 1, 2].every((d) => a.min[d] <= b.max[d] + gap && b.min[d] <= a.max[d] + gap)) parent[find(j)] = find(i);
    }
  }
  const groups = new Map<number, number[]>();
  regions.forEach((r, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), ...r]));
  return [...groups.values()];
}

/** Volume enclosed by a closed shell, positive when its triangles face out. */
function signedVolume(mesh: Mesh, tris: readonly number[]): number {
  const p = mesh.positions;
  let v = 0;
  for (const f of tris) {
    const [a, b, c] = [0, 1, 2].map((k) => 3 * mesh.indices[3 * f + k]);
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

function area(adj: MeshAdjacency, tris: readonly number[]): number {
  let a = 0;
  for (const f of tris) a += adj.areas[f];
  return a;
}

function trisBounds(mesh: Mesh, tris: readonly number[]): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const f of tris) {
    for (let k = 0; k < 3; k++) {
      const v = mesh.indices[3 * f + k];
      for (let d = 0; d < 3; d++) {
        min[d] = Math.min(min[d], mesh.positions[3 * v + d]);
        max[d] = Math.max(max[d], mesh.positions[3 * v + d]);
      }
    }
  }
  return { min: vec(min), max: vec(max) };
}

/** A point on a set of triangles: the centre of the largest, which always lies on the surface. */
function pointOn(mesh: Mesh, adj: MeshAdjacency, tris: readonly number[]): Vec3 {
  let best = tris[0];
  for (const f of tris) if (adj.areas[f] > adj.areas[best]) best = f;
  const c: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) for (let d = 0; d < 3; d++) c[d] += mesh.positions[3 * mesh.indices[3 * best + k] + d] / 3;
  return vec(c);
}

function vec(v: ArrayLike<number>): Vec3 {
  return [round(v[0], 3), round(v[1], 3), round(v[2], 3)];
}

function round(v: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f + 0;
}

function fmt(v: number, digits = 1): string {
  return String(round(v, digits));
}
