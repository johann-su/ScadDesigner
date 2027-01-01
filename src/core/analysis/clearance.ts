// How much room there is between two parts: the smallest gap, where it is, the spots tighter than a fit needs, and how much they overlap when they do. For print-in-place mechanisms (a pin in its knuckle, a captive gear) and for parts meant to go together (a lid on a box, a cover over a given part), where 0.1 mm decides between a part that moves and one that prints fused.
//
// Points spread evenly over each surface are measured against the other part's surface with signed distance (surface.ts): positive is a gap, negative is inside the other part. The overlap's volume comes from casting rays through both (volume.ts), so it needs closed meshes.

import { bounds, openEdgeCount, volume, type Mesh } from "@/core/mesh/mesh";
import { connectedPieces, meshAdjacency, type MeshAdjacency } from "./feature";
import { sampleSurface } from "./sample";
import { SurfaceQuery } from "./surface";
import { volumeDifference } from "./volume";

export type Vec3 = [number, number, number];

export interface TightSpot {
  /** Smallest gap in it, mm (0 where the parts touch). */
  gap: number;
  /** Where the gap is smallest: on part A, and the nearest point of part B. */
  at: Vec3;
  to: Vec3;
  min: Vec3;
  max: Vec3;
  /** Area of part A's surface in it, mm². */
  area: number;
  /** Part A's triangle where the gap is smallest. */
  tri: number;
  /** Part A's triangles in it. */
  tris: number[];
}

export interface Clearance {
  /** Smallest gap between the surfaces, 0 when they overlap. */
  closest: number;
  /** Where: on A, and the nearest point of B. */
  at: Vec3;
  to: Vec3;
  /** Where they overlap, if they do: extent, deepest point, and volume (closed meshes only). */
  overlap: { volume: number | null; depth: number; min: Vec3; max: Vec3; at: Vec3 } | null;
  /** Spots of A's surface closer to B than `minGap`, tightest first. */
  tight: TightSpot[];
}

/** The room between part A and part B. */
export function clearanceBetween(a: Mesh, b: Mesh, opts: { minGap: number; samples?: number; queryA?: SurfaceQuery; queryB?: SurfaceQuery; adjacencyA?: MeshAdjacency }): Clearance {
  const qa = opts.queryA ?? new SurfaceQuery(a);
  const qb = opts.queryB ?? new SurfaceQuery(b);
  const adjA = opts.adjacencyA ?? meshAdjacency(a);
  const count = opts.samples ?? 12000;
  let closest = Infinity;
  let at: Vec3 = [0, 0, 0];
  let to: Vec3 = [0, 0, 0];
  let depth = 0;
  let deepest: Vec3 | null = null;
  const inside: Vec3[] = [];
  // The samples of A closer than minGap, by triangle.
  const tightTri = new Map<number, { gap: number; at: Vec3; to: Vec3; tri: number }[]>();
  let areaPerSample = 0;

  const measure = (from: Mesh, other: SurfaceQuery, fromIsA: boolean) => {
    const s = sampleSurface(from, count, fromIsA ? 3 : 4);
    if (fromIsA) areaPerSample = s.areaPerSample;
    for (let i = 0; i < s.tris.length; i++) {
      const p: Vec3 = [s.points[3 * i], s.points[3 * i + 1], s.points[3 * i + 2]];
      const hit = other.closest(...p);
      if (!hit) continue;
      if (hit.signed < -1e-4) {
        inside.push(p);
        if (-hit.signed > depth) {
          depth = -hit.signed;
          deepest = p;
        }
        continue;
      }
      const gap = Math.max(0, hit.signed);
      if (gap < closest) {
        closest = gap;
        [at, to] = fromIsA ? [p, hit.point] : [hit.point, p];
      }
      if (fromIsA && gap < opts.minGap) {
        const f = s.tris[i];
        tightTri.set(f, [...(tightTri.get(f) ?? []), { gap, at: p, to: hit.point, tri: f }]);
      }
    }
  };
  measure(a, qb, true);
  measure(b, qa, false);

  let overlap: Clearance["overlap"] = null;
  if (inside.length) {
    const min = [0, 1, 2].map((d) => Math.min(...inside.map((p) => p[d]))) as Vec3;
    const max = [0, 1, 2].map((d) => Math.max(...inside.map((p) => p[d]))) as Vec3;
    let vol: number | null = null;
    if (openEdgeCount(a) === 0 && openEdgeCount(b) === 0) {
      const ba = bounds(a), bb = bounds(b);
      const both = { min: [0, 1, 2].map((d) => Math.min(ba.min[d], bb.min[d])) as Vec3, max: [0, 1, 2].map((d) => Math.max(ba.max[d], bb.max[d])) as Vec3 };
      // A's volume minus the part of it outside B is what they share.
      vol = Math.max(0, volume(a) - volumeDifference(qa, qb, both).missing);
    }
    overlap = { volume: vol === null ? null : round(vol, 2), depth: round(depth, 3), min: vec(min), max: vec(max), at: vec(deepest ?? inside[0]) };
    closest = 0;
  }

  // Extent and area from the tight samples themselves: a flat face is two big triangles, and only a strip of it may be tight.
  const tight: TightSpot[] = connectedPieces(adjA, [...tightTri.keys()])
    .map((tris) => {
      const points = tris.flatMap((f) => tightTri.get(f)!);
      const e = points.reduce((x, y) => (y.gap < x.gap ? y : x));
      const min = [0, 1, 2].map((d) => Math.min(...points.map((p) => p.at[d]))) as Vec3;
      const max = [0, 1, 2].map((d) => Math.max(...points.map((p) => p.at[d]))) as Vec3;
      return { gap: round(e.gap, 3), at: vec(e.at), to: vec(e.to), min: vec(min), max: vec(max), area: round(points.length * areaPerSample, 1), tri: e.tri, tris };
    })
    .sort((x, y) => x.gap - y.gap);
  // A speck beside a spot (the rim round a tight hole, where the flat face starts) is part of it.
  const merged: TightSpot[] = [];
  for (const t of tight) {
    const into = merged.find((m) => [0, 1, 2].every((d) => t.min[d] <= m.max[d] + opts.minGap && t.max[d] >= m.min[d] - opts.minGap));
    if (!into) {
      merged.push(t);
      continue;
    }
    for (let d = 0; d < 3; d++) {
      into.min[d] = Math.min(into.min[d], t.min[d]);
      into.max[d] = Math.max(into.max[d], t.max[d]);
    }
    into.area = round(into.area + t.area, 1);
    into.tris.push(...t.tris);
  }

  return { closest: round(Number.isFinite(closest) ? closest : 0, 3), at: vec(at), to: vec(to), overlap, tight: merged.filter((t) => t.area >= 0.05) };
}

/** The separate pieces of one mesh, each as its own mesh sharing the vertices, with the original triangle of each of its triangles. */
export function splitPieces(mesh: Mesh, adjacency: MeshAdjacency = meshAdjacency(mesh)): { mesh: Mesh; tris: number[] }[] {
  const all = Array.from({ length: mesh.indices.length / 3 }, (_, f) => f);
  return connectedPieces(adjacency, all).map((tris) => {
    tris.sort((x, y) => x - y);
    const indices = new Uint32Array(tris.length * 3);
    tris.forEach((f, i) => indices.set(mesh.indices.subarray(3 * f, 3 * f + 3), 3 * i));
    return { mesh: { positions: mesh.positions, indices }, tris };
  });
}

function vec(v: ArrayLike<number>): Vec3 {
  return [round(v[0], 3), round(v[1], 3), round(v[2], 3)];
}

function round(v: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f + 0;
}
