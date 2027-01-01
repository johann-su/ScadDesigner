// What a spot on a mesh is part of: the face around it, grown from the triangle across smooth edges and stopped at creases, and what that face is — flat, a cylinder (the wall of a hole, a boss, a round over an edge) or neither — with its sizes. This is what turns a note pinned at (13.25, 15, 3) into "the wall of a Ø6.5 hole along Z".
//
// It reads meshes with crisp edges: OpenSCAD renders and CAD exports. A scan or a part whose edges are all rounded has no crease to stop at, so the face grows over most of the part; that is reported as no distinct face, not as a shape.

import { triangleAreas, triangleNormals, type Mesh } from "@/core/mesh/mesh";
import { fitCircle } from "./section";

export type Vec3 = [number, number, number];

export interface MeshAdjacency {
  /** Per triangle, the triangle across each of its three edges (edge k runs from corner k to corner k+1); -1 at an open edge or where more than two triangles meet. */
  neighbours: Int32Array;
  normals: Float32Array;
  areas: Float64Array;
  totalArea: number;
}

export function meshAdjacency(mesh: Mesh): MeshAdjacency {
  const idx = mesh.indices;
  const nv = mesh.positions.length / 3;
  const nt = idx.length / 3;
  const neighbours = new Int32Array(nt * 3).fill(-1);
  // Edge → the first triangle side seen on it, or -1 once it has two.
  const firstSide = new Map<number, number>();
  for (let f = 0; f < nt; f++) {
    for (let k = 0; k < 3; k++) {
      const a = idx[3 * f + k], b = idx[3 * f + ((k + 1) % 3)];
      const key = a < b ? a * nv + b : b * nv + a;
      const seen = firstSide.get(key);
      if (seen === undefined) firstSide.set(key, 3 * f + k);
      else if (seen >= 0) {
        neighbours[seen] = f;
        neighbours[3 * f + k] = Math.floor(seen / 3);
        firstSide.set(key, -1);
      }
    }
  }
  const areas = triangleAreas(mesh);
  let totalArea = 0;
  for (const a of areas) totalArea += a;
  return { neighbours, normals: triangleNormals(mesh), areas, totalArea };
}

/** The bend, in degrees, at which two triangles belong to different faces: an edge. Between a 10-sided prism (36° between sides: faceted) and an 11-sided one (32.7°: read as round), and away from the angles polygons and chamfers commonly have, so rounding never decides. The viewport's outlines and the headless pictures use it too. */
export const CREASE_DEG = 35;

/** The face around `seed`: triangles reached across edges that bend less than `creaseDeg` (default CREASE_DEG, so a 48-sided cylinder is one face and a chamfer is not part of the face beside it). `within` limits it to some triangles, e.g. those one line of code made. */
export function growFace(adj: MeshAdjacency, seed: number, opts: { creaseDeg?: number; within?: (tri: number) => boolean } = {}): number[] {
  const nt = adj.areas.length;
  const inFace = new Uint8Array(nt);
  const within = opts.within;
  return flood(adj, seed, Math.cos(((opts.creaseDeg ?? CREASE_DEG) * Math.PI) / 180), (g) => !inFace[g] && (!within || within(g)), (g) => (inFace[g] = 1), new Float32Array(nt * 3));
}

/** Every triangle in exactly one face: the same faces growFace finds from any of their triangles. `joins` can keep triangles apart that the crease would not (those of different lines of code). */
export function partitionFaces(adj: MeshAdjacency, creaseDeg = CREASE_DEG, joins?: (from: number, to: number) => boolean): { faceOf: Int32Array; faces: number[][] } {
  const nt = adj.areas.length;
  const faceOf = new Int32Array(nt).fill(-1);
  const faces: number[][] = [];
  const eff = new Float32Array(nt * 3);
  const cosLimit = Math.cos((creaseDeg * Math.PI) / 180);
  for (let f = 0; f < nt; f++) {
    if (faceOf[f] >= 0) continue;
    const id = faces.length;
    faces.push(flood(adj, f, cosLimit, (g, from) => faceOf[g] < 0 && (!joins || joins(from, g)), (g) => (faceOf[g] = id), eff));
  }
  return { faceOf, faces };
}

/** Triangles reached from `seed` across edges bending less than the limit, among those `open` allows (asked with the triangle it would be reached from); each is passed to `take` as it is reached. */
function flood(adj: MeshAdjacency, seed: number, cosLimit: number, open: (tri: number, from: number) => boolean, take: (tri: number) => void, eff: Float32Array): number[] {
  const { neighbours, normals, areas } = adj;
  // The normal a triangle is compared by: its own, or for a sliver with none, the one of the triangle it was reached from.
  const own = (f: number) => areas[f] > 1e-12;
  take(seed);
  eff.set(normals.subarray(3 * seed, 3 * seed + 3), 3 * seed);
  const out = [seed];
  for (let head = 0; head < out.length; head++) {
    const f = out[head];
    for (let k = 0; k < 3; k++) {
      const g = neighbours[3 * f + k];
      if (g < 0 || !open(g, f)) continue;
      if (own(g)) {
        // A sliver as the seed has no normal to compare with: its neighbours set the direction.
        const unknown = !eff[3 * f] && !eff[3 * f + 1] && !eff[3 * f + 2];
        const dot = eff[3 * f] * normals[3 * g] + eff[3 * f + 1] * normals[3 * g + 1] + eff[3 * f + 2] * normals[3 * g + 2];
        if (!unknown && dot < cosLimit) continue;
        eff.set(normals.subarray(3 * g, 3 * g + 3), 3 * g);
      } else {
        eff.set(eff.subarray(3 * f, 3 * f + 3), 3 * g);
      }
      take(g);
      out.push(g);
    }
  }
  return out;
}

/** Split triangles into the pieces that are connected edge to edge: how many separate shapes one line of code made. */
export function connectedPieces(adj: MeshAdjacency, tris: Iterable<number>): number[][] {
  const wanted = new Set(tris);
  const seen = new Set<number>();
  const pieces: number[][] = [];
  for (const s of wanted) {
    if (seen.has(s)) continue;
    seen.add(s);
    const piece = [s];
    for (let head = 0; head < piece.length; head++) {
      const f = piece[head];
      for (let k = 0; k < 3; k++) {
        const g = adj.neighbours[3 * f + k];
        if (g >= 0 && wanted.has(g) && !seen.has(g)) {
          seen.add(g);
          piece.push(g);
        }
      }
    }
    pieces.push(piece);
  }
  return pieces;
}

interface FaceCommon {
  area: number;
  min: Vec3;
  max: Vec3;
  triangles: number;
  /** In a few words, for a person or an agent: "hole Ø6.5 × 7, axis Z at (10, 15)". */
  summary: string;
}

export type FaceFit = FaceCommon &
  (
    | { kind: "plane"; normal: Vec3; offset: number }
    | {
        kind: "cylinder";
        /** hole: the surface faces its axis (a bore, an inside round); boss: it faces away (a pin, a rounded edge). */
        role: "hole" | "boss";
        /** Sign made canonical: the first clear component is positive. */
        axis: Vec3;
        /** On the axis, halfway along the face. */
        center: Vec3;
        diameter: number;
        length: number;
        /** How far round the axis the face goes: 360 for a full hole or boss, 90 for a round over an edge. */
        sweepDeg: number;
      }
    | { kind: "freeform"; /** false when the face ran over most of the mesh: no crease bounds it. */ distinct: boolean }
  );

const PLANE_SPREAD = 0.004;
const CYLINDER_FIT = 0.01;

/** What a face is, with its sizes. */
export function fitFace(mesh: Mesh, adj: MeshAdjacency, tris: readonly number[]): FaceFit {
  const p = mesh.positions;
  const idx = mesh.indices;
  const { normals, areas } = adj;
  let area = 0;
  const mean: Vec3 = [0, 0, 0];
  const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const verts = new Set<number>();
  for (const f of tris) {
    const a = areas[f];
    area += a;
    for (let i = 0; i < 3; i++) {
      mean[i] += a * normals[3 * f + i];
      for (let j = 0; j < 3; j++) S[i][j] += a * normals[3 * f + i] * normals[3 * f + j];
    }
    for (let k = 0; k < 3; k++) verts.add(idx[3 * f + k]);
  }
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const v of verts) {
    for (let d = 0; d < 3; d++) {
      min[d] = Math.min(min[d], p[3 * v + d]);
      max[d] = Math.max(max[d], p[3 * v + d]);
    }
  }
  const common = { area: round(area, 2), min: roundVec(min), max: roundVec(max), triangles: tris.length };
  if (area <= 0) return { ...common, kind: "freeform", distinct: true, summary: "a degenerate face" };
  const { values, vectors } = symmetricEigen(S.map((row) => row.map((x) => x / area)));
  const order = [0, 1, 2].sort((a, b) => values[a] - values[b]);
  const [lo, mid] = [values[order[0]], values[order[1]]];

  if (mid < PLANE_SPREAD) {
    const normal = normalize(mean);
    let offset = 0;
    for (const f of tris) {
      const c = centroid(p, idx, f);
      offset += areas[f] * dot(normal, c);
    }
    offset /= area;
    const n = roundVec(normal, 4);
    return { ...common, kind: "plane", normal: n, offset: round(offset), summary: planeWords(n, offset, min, max, area) };
  }

  if (lo < PLANE_SPREAD) {
    const axis = canonical(vectors[order[0]]);
    const helper: Vec3 = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const u = normalize(cross(helper, axis));
    const w = cross(axis, u);
    const pts: [number, number][] = [];
    let aMin = Infinity, aMax = -Infinity;
    for (const v of verts) {
      const q: Vec3 = [p[3 * v], p[3 * v + 1], p[3 * v + 2]];
      pts.push([dot(q, u), dot(q, w)]);
      const s = dot(q, axis);
      aMin = Math.min(aMin, s);
      aMax = Math.max(aMax, s);
    }
    const circle = pts.length >= 3 ? fitCircle(pts) : null;
    if (circle && circle.residual <= Math.max(CYLINDER_FIT * circle.r, 0.02)) {
      const mid = (aMin + aMax) / 2;
      const center: Vec3 = [0, 1, 2].map((i) => circle.cx * u[i] + circle.cy * w[i] + mid * axis[i]) as Vec3;
      // Facing the axis or away from it, by area; and how far round it the normals go.
      let facing = 0;
      const angles: number[] = [];
      for (const f of tris) {
        const c = centroid(p, idx, f);
        const radial = sub(c, center);
        const n: Vec3 = [normals[3 * f], normals[3 * f + 1], normals[3 * f + 2]];
        facing += areas[f] * dot(n, radial);
        if (areas[f] > 1e-12) angles.push(Math.atan2(dot(n, w), dot(n, u)));
      }
      const role = facing < 0 ? "hole" : "boss";
      const sweepDeg = sweep(angles);
      const cyl = { axis: roundVec(axis, 4), center: roundVec(center), diameter: round(2 * circle.r), length: round(aMax - aMin), sweepDeg: Math.round(sweepDeg) };
      return { ...common, kind: "cylinder", role, ...cyl, summary: cylinderWords(role, cyl) };
    }
  }

  const distinct = area <= 0.3 * adj.totalArea;
  return { ...common, kind: "freeform", distinct, summary: distinct ? `curved surface, ${fmt(area)} mm²` : "no distinct face here (rounded or scanned surface)" };
}

/** The face at a triangle, fitted. */
export function faceAt(mesh: Mesh, adj: MeshAdjacency, tri: number, within?: (tri: number) => boolean): FaceFit {
  return fitFace(mesh, adj, growFace(adj, tri, { within }));
}

/** Degrees round the axis covered by normals at these angles (radians): the circle less its largest empty gap, with one typical step added back, since the normals of a faceted surface sit at the middles of its facets. */
function sweep(angles: number[]): number {
  if (angles.length < 2) return 0;
  const a = angles.map((x) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)).sort((x, y) => x - y);
  const gaps = a.map((x, i) => (i + 1 < a.length ? a[i + 1] - x : a[0] + 2 * Math.PI - x)).filter((g) => g > 1e-6);
  if (gaps.length === 0) return 0;
  const largest = Math.max(...gaps);
  const sorted = [...gaps].sort((x, y) => x - y);
  const typical = sorted[Math.floor(sorted.length / 2)];
  return Math.min(360, ((2 * Math.PI - largest + typical) * 180) / Math.PI);
}

function planeWords(n: Vec3, offset: number, min: Vec3, max: Vec3, area: number): string {
  const axis = n.findIndex((c) => Math.abs(c) > 0.9999);
  if (axis < 0) return `flat face facing [${n.map((c) => fmt(c, 3)).join(", ")}], ${fmt(area)} mm²`;
  const [a, b] = [0, 1, 2].filter((d) => d !== axis);
  return `flat face facing ${n[axis] > 0 ? "+" : "-"}${"XYZ"[axis]} at ${"xyz"[axis]} = ${fmt(Math.abs(offset) < 5e-4 ? 0 : offset * Math.sign(n[axis]))}, ${fmt(max[a] - min[a])} × ${fmt(max[b] - min[b])} mm`;
}

function cylinderWords(role: "hole" | "boss", c: { axis: Vec3; center: Vec3; diameter: number; length: number; sweepDeg: number }): string {
  const axis = c.axis.findIndex((x) => Math.abs(x) > 0.9999);
  const along = axis >= 0 ? `axis ${"XYZ"[axis]}` : `axis [${c.axis.map((x) => fmt(x, 3)).join(", ")}]`;
  const where = axis >= 0 ? `(${[0, 1, 2].filter((d) => d !== axis).map((d) => fmt(c.center[d])).join(", ")})` : `[${c.center.map((x) => fmt(x)).join(", ")}]`;
  if (c.sweepDeg >= 340) return `${role === "hole" ? "hole" : "round boss"} Ø${fmt(c.diameter)} × ${fmt(c.length)}, ${along} at ${where}`;
  return `${role === "hole" ? "inside round" : "rounded edge"} R${fmt(c.diameter / 2)} over ${c.sweepDeg}°, ${fmt(c.length)} long, ${along} at ${where}`;
}

/** Eigenvalues and unit eigenvectors of a symmetric 3×3 matrix, by Jacobi rotations. */
export function symmetricEigen(m: number[][]): { values: number[]; vectors: Vec3[] } {
  const a = m.map((r) => [...r]);
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweepNo = 0; sweepNo < 50; sweepNo++) {
    let p = 0, q = 1;
    for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) if (Math.abs(a[i][j]) > Math.abs(a[p][q])) [p, q] = [i, j];
    if (Math.abs(a[p][q]) < 1e-15) break;
    const theta = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]);
    const c = Math.cos(theta), s = Math.sin(theta);
    for (let k = 0; k < 3; k++) {
      const kp = a[k][p], kq = a[k][q];
      a[k][p] = c * kp - s * kq;
      a[k][q] = s * kp + c * kq;
    }
    for (let k = 0; k < 3; k++) {
      const pk = a[p][k], qk = a[q][k];
      a[p][k] = c * pk - s * qk;
      a[q][k] = s * pk + c * qk;
    }
    for (let k = 0; k < 3; k++) {
      const kp = v[k][p], kq = v[k][q];
      v[k][p] = c * kp - s * kq;
      v[k][q] = s * kp + c * kq;
    }
  }
  return { values: [a[0][0], a[1][1], a[2][2]], vectors: [0, 1, 2].map((i) => [v[0][i], v[1][i], v[2][i]] as Vec3) };
}

function centroid(p: Float32Array, idx: Uint32Array, f: number): Vec3 {
  const out: Vec3 = [0, 0, 0];
  for (let k = 0; k < 3; k++) for (let d = 0; d < 3; d++) out[d] += p[3 * idx[3 * f + k] + d] / 3;
  return out;
}

/** A direction without a sign of its own (an axis), with the first clear component made positive. */
function canonical(v: Vec3): Vec3 {
  const first = v.find((c) => Math.abs(c) > 1e-6) ?? 1;
  return first < 0 ? [-v[0], -v[1], -v[2]] : [v[0], v[1], v[2]];
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function normalize(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
function round(v: number, digits = 3): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f + 0;
}
function roundVec(v: Vec3, digits = 3): Vec3 {
  return [round(v[0], digits), round(v[1], digits), round(v[2], digits)];
}
/** A number for words: at most `digits` decimals, no trailing zeros. */
function fmt(v: number, digits = 2): string {
  return String(round(v, digits));
}
