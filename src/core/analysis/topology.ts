// The faces, edges and corners of a mesh as a person means them. OpenSCAD has no such topology of its own — it writes triangles, whose edges include every diagonal of every flat face and every seam of a faceted cylinder — so it is recovered: faces are the regions bounded by creases (feature.ts), an edge is where two faces meet, chained along the mesh edges between them, and a corner is where three or more faces meet. That is what a CAD program calls the faces, edges and vertices you click.
//
// On a render or a CAD export this finds the design's edges: a hole's rim is one round edge, a box has twelve straight ones. On a scan, noise makes creases everywhere, and the edges between them mean nothing: `crisp` says which kind of mesh it is.

import type { Mesh } from "@/core/mesh/mesh";
import { CREASE_DEG, partitionFaces, symmetricEigen, type MeshAdjacency, type Vec3 } from "./feature";
import { fitCircle } from "./section";

export interface TopoEdge {
  /** The faces on either side, lower id first; -1 for the open side of a rim (a mesh with a hole in it). */
  faces: [number, number];
  /** A triangle on each side along the middle of the edge (-1 on an open side): its source tag says which code made that side. */
  sideTris: [number, number];
  /** Mesh vertices along the edge in order; the first again at the end when it is closed. */
  verts: number[];
  closed: boolean;
}

export interface TopoCorner {
  vertex: number;
  /** The faces meeting there, each with one of its triangles at the corner. */
  faces: number[];
  tris: number[];
}

export interface MeshTopology {
  faceOf: Int32Array;
  faces: number[][];
  faceArea: Float64Array;
  edges: TopoEdge[];
  corners: TopoCorner[];
  /** The mesh has clean edges (a render, a CAD export), not the noise of a scan: it has exactly coplanar neighbouring triangles, as only a tessellation does. */
  crisp: boolean;
}

export function meshTopology(mesh: Mesh, adj: MeshAdjacency, creaseDeg = CREASE_DEG): MeshTopology {
  const { faceOf, faces } = partitionFaces(adj, creaseDeg);
  const idx = mesh.indices;
  const nt = idx.length / 3;
  const faceArea = new Float64Array(faces.length);
  for (let f = 0; f < nt; f++) faceArea[faceOf[f]] += adj.areas[f];

  // Mesh edges between two faces (or a face and nothing), grouped by the pair; and the faces at every vertex.
  const byPair = new Map<string, { faces: [number, number]; segs: [number, number, number, number][] }>();
  const atVertex = new Map<number, Map<number, number>>();
  const onRim = new Set<number>();
  for (let f = 0; f < nt; f++) {
    for (let k = 0; k < 3; k++) {
      const a = idx[3 * f + k], b = idx[3 * f + ((k + 1) % 3)];
      let m = atVertex.get(a);
      if (!m) atVertex.set(a, (m = new Map()));
      if (!m.has(faceOf[f])) m.set(faceOf[f], f);
      const g = adj.neighbours[3 * f + k];
      if (g >= 0 && (g < f || faceOf[g] === faceOf[f])) continue;
      if (g < 0) {
        onRim.add(a);
        onRim.add(b);
      }
      const other = g < 0 ? -1 : faceOf[g];
      const low = other < 0 ? faceOf[f] : Math.min(faceOf[f], other);
      const high = other < 0 ? -1 : Math.max(faceOf[f], other);
      const key = `${low}|${high}`;
      let entry = byPair.get(key);
      if (!entry) byPair.set(key, (entry = { faces: [low, high], segs: [] }));
      // Triangles in the order of the pair's faces.
      entry.segs.push(faceOf[f] === low ? [a, b, f, g] : [a, b, g, f]);
    }
  }
  const corners: TopoCorner[] = [];
  const isCorner = new Set<number>();
  for (const [v, m] of atVertex) {
    if (m.size + (onRim.has(v) ? 1 : 0) < 3) continue;
    isCorner.add(v);
    corners.push({ vertex: v, faces: [...m.keys()], tris: [...m.values()] });
  }

  // Chain each pair's segments into edges, broken at corners and at forks.
  const edges: TopoEdge[] = [];
  for (const { faces: pair, segs } of byPair.values()) {
    const next = new Map<number, { to: number; seg: number }[]>();
    segs.forEach(([a, b], i) => {
      for (const [u, w] of [[a, b], [b, a]]) {
        let list = next.get(u);
        if (!list) next.set(u, (list = []));
        list.push({ to: w, seg: i });
      }
    });
    const used = new Uint8Array(segs.length);
    const isEnd = (v: number) => isCorner.has(v) || next.get(v)!.length !== 2;
    // Open chains from their ends first, then what is left is closed loops.
    const starts = [...next.keys()].sort((u, w) => Number(!isEnd(u)) - Number(!isEnd(w)));
    for (const s of starts) {
      for (const first of next.get(s)!) {
        if (used[first.seg]) continue;
        const verts = [s];
        const segList: number[] = [];
        let step = first;
        for (;;) {
          used[step.seg] = 1;
          segList.push(step.seg);
          verts.push(step.to);
          if (step.to === s || isEnd(step.to)) break;
          const onward = next.get(step.to)!.find((e) => !used[e.seg]);
          if (!onward) break;
          step = onward;
        }
        const middle = segs[segList[Math.floor(segList.length / 2)]];
        edges.push({ faces: pair, sideTris: [middle[2], middle[3]], verts, closed: verts[0] === verts[verts.length - 1] && verts.length > 2 });
      }
    }
  }

  // A CAD tessellation puts exactly coplanar neighbours on every flat face and every flat quad of a curved one; a scan's noise leaves practically none. A part rounded all over still has plenty, where a test for "mostly planes and cylinders" would take it for a scan. Judged leniently: a CAD part taken for a scan would lose its edges, a scan taken for a CAD part only offers some noise.
  const flat = Math.cos((0.01 * Math.PI) / 180);
  let interior = 0, coplanar = 0;
  for (let f = 0; f < nt; f++) {
    for (let k = 0; k < 3; k++) {
      const g = adj.neighbours[3 * f + k];
      if (g < f) continue;
      interior++;
      const n = adj.normals;
      if (n[3 * f] * n[3 * g] + n[3 * f + 1] * n[3 * g + 1] + n[3 * f + 2] * n[3 * g + 2] > flat) coplanar++;
    }
  }
  // A scan with a flat base filled in has coplanar triangles there, but noise still cuts the rest into faces of a triangle or two.
  const fragmented = faces.length > 500 && faces.length > 0.2 * nt;
  const crisp = !fragmented && coplanar >= 0.02 * interior && edges.length <= 20_000;
  return { faceOf, faces, faceArea, edges, corners, crisp };
}

/** The edge nearest a point, and the nearest point on it. */
export function nearestEdge(mesh: Mesh, topo: MeshTopology, p: Vec3): { edge: number; point: Vec3; distance: number } | null {
  let best: { edge: number; point: Vec3; distance: number } | null = null;
  const pos = mesh.positions;
  topo.edges.forEach((e, i) => {
    for (let s = 0; s + 1 < e.verts.length; s++) {
      const q = closestOnSegment(p, at(pos, e.verts[s]), at(pos, e.verts[s + 1]));
      const d = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
      if (!best || d < best.distance) best = { edge: i, point: q, distance: d };
    }
  });
  return best;
}

/** The corner nearest a point. */
export function nearestCorner(mesh: Mesh, topo: MeshTopology, p: Vec3): { corner: number; point: Vec3; distance: number } | null {
  let best: { corner: number; point: Vec3; distance: number } | null = null;
  topo.corners.forEach((c, i) => {
    const q = at(mesh.positions, c.vertex);
    const d = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
    if (!best || d < best.distance) best = { corner: i, point: q, distance: d };
  });
  return best;
}

export interface EdgeShape {
  kind: "line" | "circle" | "arc" | "curve";
  /** An edge along the open rim of a mesh with a hole. */
  rim?: true;
  length: number;
  start: Vec3;
  end: Vec3;
  /** A line's direction. */
  direction?: Vec3;
  /** A circle's or an arc's axis (sign made canonical), centre, diameter and how far round it goes. */
  axis?: Vec3;
  center?: Vec3;
  diameter?: number;
  sweepDeg?: number;
  /** In a few words: "round edge Ø6, axis Z at (10, 10), z = 5". */
  summary: string;
}

/** What an edge is: straight, round (a circle or an arc, in a plane) or a curve, with its sizes. */
export function describeEdge(mesh: Mesh, topo: MeshTopology, i: number): EdgeShape {
  const e = topo.edges[i];
  const pts = e.verts.map((v) => at(mesh.positions, v));
  let length = 0;
  for (let s = 1; s < pts.length; s++) length += dist(pts[s], pts[s - 1]);
  const start = roundVec(pts[0]);
  const end = roundVec(pts[pts.length - 1]);
  const base = { length: round(length), start, end, ...(e.faces[1] < 0 ? { rim: true as const } : {}) };
  const rimWord = e.faces[1] < 0 ? "open rim, " : "";
  const tol = Math.max(1e-4, 1e-3 * length);

  // Straight: every point on the chord.
  const chord = sub(pts[pts.length - 1], pts[0]);
  const chordLen = Math.hypot(...chord);
  if (!e.closed && chordLen > 0 && pts.every((q) => Math.hypot(...cross(sub(q, pts[0]), chord)) / chordLen <= tol)) {
    const direction = roundVec(canonical(scale(chord, 1 / chordLen)), 4);
    return { ...base, kind: "line", direction, summary: `${rimWord}straight edge, ${fmt(length)} mm ${alongWords(direction)}, from (${start.map((v) => fmt(v)).join(", ")}) to (${end.map((v) => fmt(v)).join(", ")})` };
  }

  // Round: the points lie in a plane and on a circle in it.
  const loop = e.closed ? pts.slice(0, -1) : pts;
  if (loop.length >= 4) {
    const c: Vec3 = [0, 0, 0];
    for (const q of loop) for (let d = 0; d < 3; d++) c[d] += q[d] / loop.length;
    const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const q of loop) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) M[a][b] += (q[a] - c[a]) * (q[b] - c[b]);
    const { values, vectors } = symmetricEigen(M);
    const axis = canonical(vectors[values.indexOf(Math.min(...values))]);
    const flat = loop.every((q) => Math.abs(dot(sub(q, c), axis)) <= Math.max(tol, 1e-3));
    if (flat) {
      const helper: Vec3 = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const u = normalize(cross(helper, axis));
      const w = cross(axis, u);
      const fit = fitCircle(loop.map((q) => [dot(q, u), dot(q, w)] as [number, number]));
      if (fit && fit.residual <= Math.max(0.01 * fit.r, 0.02)) {
        const height = dot(c, axis);
        const center = roundVec([0, 1, 2].map((d) => fit.cx * u[d] + fit.cy * w[d] + height * axis[d]) as Vec3);
        const angles = loop.map((q) => Math.atan2(dot(q, w) - fit.cy, dot(q, u) - fit.cx));
        const sweepDeg = e.closed ? 360 : Math.round(sweepOf(angles));
        const round3 = { axis: roundVec(axis, 4), center, diameter: round(2 * fit.r), sweepDeg };
        const where = roundWords(round3.axis, center);
        if (sweepDeg >= 355) return { ...base, kind: "circle", ...round3, summary: `${rimWord}round edge Ø${fmt(2 * fit.r)}, ${where}` };
        return { ...base, kind: "arc", ...round3, summary: `${rimWord}arc R${fmt(fit.r)} over ${sweepDeg}°, ${where}` };
      }
    }
  }
  return { ...base, kind: "curve", summary: `${rimWord}curved edge, ${fmt(length)} mm` };
}

/** Where a corner is and how many faces meet there. */
export function describeCorner(mesh: Mesh, topo: MeshTopology, i: number): { point: Vec3; summary: string } {
  const c = topo.corners[i];
  const point = roundVec(at(mesh.positions, c.vertex));
  return { point, summary: `corner of ${c.faces.length} faces at (${point.map((v) => fmt(v)).join(", ")})` };
}

/** Degrees covered by points at these angles round a centre: the circle less its largest gap. */
function sweepOf(angles: number[]): number {
  const a = angles.map((x) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)).sort((x, y) => x - y);
  let largest = 0;
  for (let i = 0; i < a.length; i++) largest = Math.max(largest, (i + 1 < a.length ? a[i + 1] : a[0] + 2 * Math.PI) - a[i]);
  return ((2 * Math.PI - largest) * 180) / Math.PI;
}

function alongWords(d: Vec3): string {
  const axis = d.findIndex((c) => Math.abs(c) > 0.9999);
  return axis >= 0 ? `along ${"XYZ"[axis]}` : `along [${d.map((c) => fmt(c, 3)).join(", ")}]`;
}

function roundWords(axis: Vec3, center: Vec3): string {
  const a = axis.findIndex((c) => Math.abs(c) > 0.9999);
  if (a < 0) return `axis [${axis.map((c) => fmt(c, 3)).join(", ")}] at (${center.map((v) => fmt(v)).join(", ")})`;
  const [p, q] = [0, 1, 2].filter((d) => d !== a);
  return `axis ${"XYZ"[a]} at (${fmt(center[p])}, ${fmt(center[q])}), ${"xyz"[a]} = ${fmt(center[a])}`;
}

function closestOnSegment(p: Vec3, a: Vec3, b: Vec3): Vec3 {
  const ab = sub(b, a);
  const len2 = dot(ab, ab);
  const t = len2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / len2)) : 0;
  return [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t];
}

const at = (pos: Float32Array, v: number): Vec3 => [pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
function normalize(v: Vec3): Vec3 {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
function canonical(v: Vec3): Vec3 {
  const first = v.find((c) => Math.abs(c) > 1e-6) ?? 1;
  return first < 0 ? [-v[0], -v[1], -v[2]] : [v[0], v[1], v[2]];
}
function round(v: number, digits = 3): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f + 0;
}
function roundVec(v: Vec3, digits = 3): Vec3 {
  return [round(v[0], digits), round(v[1], digits), round(v[2], digits)];
}
function fmt(v: number, digits = 2): string {
  return String(round(v, digits));
}
