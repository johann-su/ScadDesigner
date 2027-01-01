// Where a slicer's print differs from the model: surface it prints nothing near (material it drops — a wall thinner than it can print, a skin that falls between two layers) and extrusions outside the model (material it adds — an open mesh filled wrongly), with where it prints the features the printability checks reason about (overhang walls, bridges, a brim). For checking those checks against a real slicer; see src/node/orca.ts.

import type { Mesh } from "@/core/mesh/mesh";
import { sampleSurface } from "@/core/analysis/sample";
import { SurfaceQuery } from "@/core/analysis/surface";
import { NOT_THE_PART, type Extrusion, type SlicedPrint } from "./gcode";

export type Vec3 = [number, number, number];

export interface SliceRegion {
  /** Sample points in it. */
  count: number;
  /** Surface area it covers (dropped) or filament path length in it (added), roughly. */
  size: number;
  min: Vec3;
  max: Vec3;
}

export interface SliceComparison {
  /** Share of the model's surface the slicer prints within reach of, %. */
  coveredPct: number;
  /** Surface the slicer prints nothing near, grouped: material it drops. */
  dropped: SliceRegion[];
  /** The part's extrusions clearly outside the model, grouped: material it adds. */
  added: SliceRegion[];
  /** Per feature type (part and not), where it is printed and how much. */
  features: Record<string, { e: number; min: Vec3; max: Vec3 }>;
}

/**
 * Compare a print with the model it was sliced from. `offset` is what was added to the model's coordinates before slicing (print = model + offset). `reach` is how far from an extrusion's centre line a surface counts as printed (default 0.6 mm: half a line and some); a layer covers from its top down by its height, with half a layer either way.
 */
export function compareSlice(mesh: Mesh, print: SlicedPrint, opts: { offset?: Vec3; reach?: number; samples?: number; query?: SurfaceQuery } = {}): SliceComparison {
  const [ox, oy, oz] = opts.offset ?? [0, 0, 0];
  const reach = opts.reach ?? 0.6;
  const part: Extrusion[] = [];
  const features: SliceComparison["features"] = {};
  for (const ex of print.extrusions) {
    const e = { ...ex, x0: ex.x0 - ox, y0: ex.y0 - oy, x1: ex.x1 - ox, y1: ex.y1 - oy, z: ex.z - oz };
    const f = (features[e.type] ??= { e: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
    f.e += e.e;
    grow(f.min, f.max, [Math.min(e.x0, e.x1), Math.min(e.y0, e.y1), e.z - e.height]);
    grow(f.min, f.max, [Math.max(e.x0, e.x1), Math.max(e.y0, e.y1), e.z]);
    if (!NOT_THE_PART.test(e.type)) part.push(e);
  }
  for (const f of Object.values(features)) {
    f.e = round(f.e, 2);
    f.min = f.min.map((v) => round(v, 2)) as Vec3;
    f.max = f.max.map((v) => round(v, 2)) as Vec3;
  }

  // The part's extrusions by layer, in 1 mm cells.
  const CELL = 1;
  const layerTops = [...new Set(part.map((e) => e.z))].sort((a, b) => a - b);
  const layerIndex = new Map(layerTops.map((z, i) => [z, i]));
  const heightOf = new Map<number, number>();
  const grid = layerTops.map(() => new Map<string, Extrusion[]>());
  for (const e of part) {
    heightOf.set(e.z, Math.max(heightOf.get(e.z) ?? 0, e.height));
    const cells = grid[layerIndex.get(e.z)!];
    for (let cx = Math.floor((Math.min(e.x0, e.x1) - reach) / CELL); cx <= Math.floor((Math.max(e.x0, e.x1) + reach) / CELL); cx++) {
      for (let cy = Math.floor((Math.min(e.y0, e.y1) - reach) / CELL); cy <= Math.floor((Math.max(e.y0, e.y1) + reach) / CELL); cy++) {
        const k = `${cx},${cy}`;
        const list = cells.get(k);
        if (list) list.push(e);
        else cells.set(k, [e]);
      }
    }
  }
  const printedNear = (x: number, y: number, z: number): boolean => {
    for (let i = 0; i < layerTops.length; i++) {
      const top = layerTops[i];
      const h = heightOf.get(top)!;
      if (top + h / 2 < z) continue;
      if (top - h - h / 2 > z) break;
      for (const e of grid[i].get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`) ?? []) {
        if (segmentDistance(x, y, e) <= reach) return true;
      }
    }
    return false;
  };

  const s = sampleSurface(mesh, opts.samples ?? 6000, 11);
  const dropped: Vec3[] = [];
  for (let i = 0; i < s.tris.length; i++) {
    const p: Vec3 = [s.points[3 * i], s.points[3 * i + 1], s.points[3 * i + 2]];
    if (!printedNear(...p)) dropped.push(p);
  }

  // Points along the part's paths, at the middle of their layer, clearly outside the model.
  const query = opts.query ?? new SurfaceQuery(mesh);
  const total = part.reduce((sum, e) => sum + Math.hypot(e.x1 - e.x0, e.y1 - e.y0), 0);
  const step = Math.max(0.5, total / 20000);
  const added: Vec3[] = [];
  let travelled = 0;
  let next = step / 2;
  for (const e of part) {
    const len = Math.hypot(e.x1 - e.x0, e.y1 - e.y0);
    for (; len > 0 && next <= travelled + len; next += step) {
      const t = (next - travelled) / len;
      const p: Vec3 = [e.x0 + (e.x1 - e.x0) * t, e.y0 + (e.y1 - e.y0) * t, e.z - e.height / 2];
      const hit = query.closest(...p);
      // Outside by more than half the line and a layer: past what rounding to lines and layers explains.
      if (hit && hit.signed > e.width / 2 + e.height + 0.1) added.push(p);
    }
    travelled += len;
  }

  return {
    coveredPct: round(s.tris.length ? (100 * (s.tris.length - dropped.length)) / s.tris.length : 100, 1),
    dropped: cluster(dropped, s.areaPerSample),
    added: cluster(added, step),
    features,
  };
}

/** Points grouped by touching 1 mm cells, biggest first. */
function cluster(points: Vec3[], each: number): SliceRegion[] {
  const key = (p: Vec3) => p.map((v) => Math.floor(v)).join(",");
  const cells = new Map<string, Vec3[]>();
  for (const p of points) {
    const k = key(p);
    const list = cells.get(k);
    if (list) list.push(p);
    else cells.set(k, [p]);
  }
  const seen = new Set<string>();
  const regions: SliceRegion[] = [];
  for (const start of cells.keys()) {
    if (seen.has(start)) continue;
    seen.add(start);
    const stack = [start];
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    let count = 0;
    while (stack.length) {
      const k = stack.pop()!;
      for (const p of cells.get(k)!) {
        grow(min, max, p);
        count++;
      }
      const [cx, cy, cz] = k.split(",").map(Number);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const n = `${cx + dx},${cy + dy},${cz + dz}`;
        if (cells.has(n) && !seen.has(n)) {
          seen.add(n);
          stack.push(n);
        }
      }
    }
    regions.push({ count, size: round(count * each, 2), min: min.map((v) => round(v, 2)) as Vec3, max: max.map((v) => round(v, 2)) as Vec3 });
  }
  return regions.sort((a, b) => b.count - a.count);
}

function segmentDistance(x: number, y: number, e: Extrusion): number {
  const dx = e.x1 - e.x0, dy = e.y1 - e.y0;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - e.x0) * dx + (y - e.y0) * dy) / len2)) : 0;
  return Math.hypot(x - (e.x0 + t * dx), y - (e.y0 + t * dy));
}

function grow(min: Vec3, max: Vec3, p: ArrayLike<number>): void {
  for (let d = 0; d < 3; d++) {
    min[d] = Math.min(min[d], p[d]);
    max[d] = Math.max(max[d], p[d]);
  }
}

function round(v: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f + 0;
}
