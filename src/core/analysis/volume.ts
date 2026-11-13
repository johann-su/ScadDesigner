// Volume between two solids — material the model is missing and material it has in excess — by casting rays along each axis and comparing where each solid is inside. No boolean is computed, so it works on any triangulation, including meshes that touch themselves or are not quite manifold, as long as they are closed.
//
// Inside is counted by winding (+1 entering, -1 leaving, inside while positive), not by parity: a ray through an edge hits both triangles that share it, which parity would count as in-out-in.

import { boundsDiagonal, type Bounds } from "@/core/mesh/mesh";
import type { SurfaceQuery } from "./surface";

export interface VolumeDifference {
  /** mm³ inside the target but not the model. */
  missing: number;
  /** mm³ inside the model but not the target. */
  excess: number;
  /** Ray spacing used, mm. */
  cell: number;
  /** The same two numbers per ray direction; their spread says how far to trust the totals. */
  perAxis: { axis: "x" | "y" | "z"; missing: number; excess: number }[];
}

export function volumeDifference(
  target: SurfaceQuery,
  model: SurfaceQuery,
  bounds: Bounds,
  opts: { raysPerAxis?: number } = {},
): VolumeDifference {
  const res = opts.raysPerAxis ?? 128;
  const pad = boundsDiagonal(bounds) * 0.01 + 1e-3;
  const perAxis: VolumeDifference["perAxis"] = [];
  let cellUsed = 0;
  for (const axis of [0, 1, 2] as const) {
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    const su = bounds.max[u] - bounds.min[u];
    const sv = bounds.max[v] - bounds.min[v];
    const cell = Math.max(su, sv) / res || 1;
    cellUsed = Math.max(cellUsed, cell);
    const nu = Math.max(1, Math.ceil(su / cell));
    const nv = Math.max(1, Math.ceil(sv / cell));
    const dir: [number, number, number] = [0, 0, 0];
    dir[axis] = 1;
    let missing = 0;
    let excess = 0;
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < nv; j++) {
        const origin: [number, number, number] = [0, 0, 0];
        origin[axis] = bounds.min[axis] - pad;
        // Rays through cell centres, nudged off the grid so they don't run exactly along the edges of axis-aligned CAD faces.
        origin[u] = bounds.min[u] + (i + 0.5) * cell + cell * 1.37e-4;
        origin[v] = bounds.min[v] + (j + 0.5) * cell + cell * 2.11e-4;
        const a = insideIntervals(target.rayHits(origin, dir));
        const b = insideIntervals(model.rayHits(origin, dir));
        missing += lengthOfDifference(a, b);
        excess += lengthOfDifference(b, a);
      }
    }
    const area = cell * cell;
    perAxis.push({ axis: "xyz"[axis] as "x" | "y" | "z", missing: missing * area, excess: excess * area });
  }
  const mean = (k: "missing" | "excess") => perAxis.reduce((s, p) => s + p[k], 0) / perAxis.length;
  return { missing: mean("missing"), excess: mean("excess"), cell: cellUsed, perAxis };
}

/** Inside intervals along a ray from its sorted hits. */
export function insideIntervals(hits: { t: number; enter: 1 | -1 }[]): [number, number][] {
  const out: [number, number][] = [];
  let winding = 0;
  let start = 0;
  for (const h of hits) {
    const before = winding;
    winding += h.enter;
    if (before <= 0 && winding > 0) start = h.t;
    else if (before > 0 && winding <= 0) out.push([start, h.t]);
  }
  return out;
}

/** Total length of `a` minus `b` for two sorted, disjoint interval lists. */
export function lengthOfDifference(a: [number, number][], b: [number, number][]): number {
  let total = 0;
  let j = 0;
  for (const [s, e] of a) {
    let cursor = s;
    while (j < b.length && b[j][1] <= cursor) j++;
    let k = j;
    while (k < b.length && b[k][0] < e) {
      if (b[k][0] > cursor) total += b[k][0] - cursor;
      cursor = Math.max(cursor, b[k][1]);
      k++;
    }
    if (cursor < e) total += e - cursor;
  }
  return total;
}
