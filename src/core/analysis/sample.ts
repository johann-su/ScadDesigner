// Points spread evenly over a surface by area, for statistics that don't depend on how a mesh happens to be triangulated: a CAD export has a few huge triangles on a flat face and thousands on a small fillet, and per-vertex numbers would weigh the fillet a thousand times more.
//
// Sampling is systematic (one point every `area / count` along the cumulative area) with a seeded jitter, so the same meshes always give the same numbers — a comparison that changes between two runs of the same code would make the loop of edit, render, compare useless.

import { triangleAreas, type Mesh } from "@/core/mesh/mesh";

export interface SurfaceSamples {
  points: Float32Array;
  /** Triangle each point lies on. */
  tris: Uint32Array;
  /** Surface area each point stands for. */
  areaPerSample: number;
  count: number;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function sampleSurface(mesh: Mesh, count: number, seed = 1): SurfaceSamples {
  const areas = triangleAreas(mesh);
  let total = 0;
  for (const a of areas) total += a;
  if (total === 0 || count <= 0) return { points: new Float32Array(0), tris: new Uint32Array(0), areaPerSample: 0, count: 0 };
  const step = total / count;
  const rand = mulberry32(seed);
  const points = new Float32Array(count * 3);
  const tris = new Uint32Array(count);
  const pos = mesh.positions;
  const t = mesh.indices;
  let next = rand() * step;
  let acc = 0;
  let k = 0;
  for (let f = 0; f < areas.length && k < count; f++) {
    acc += areas[f];
    while (next < acc && k < count) {
      // Uniform point in the triangle.
      let r1 = rand();
      let r2 = rand();
      if (r1 + r2 > 1) {
        r1 = 1 - r1;
        r2 = 1 - r2;
      }
      const a = t[3 * f] * 3, b = t[3 * f + 1] * 3, c = t[3 * f + 2] * 3;
      for (let d = 0; d < 3; d++) {
        points[3 * k + d] = pos[a + d] + r1 * (pos[b + d] - pos[a + d]) + r2 * (pos[c + d] - pos[a + d]);
      }
      tris[k] = f;
      k++;
      next += step;
    }
  }
  return { points: points.slice(0, k * 3), tris: tris.slice(0, k), areaPerSample: step, count: k };
}
