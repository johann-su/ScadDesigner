// A deviation value at every vertex of a mesh, for colouring it. A CAD mesh has huge triangles (a flat face is two of them), so a per-vertex map on the mesh as it is would smear one reading across the whole face. Triangles are therefore subdivided first, each into a grid fine enough for the map, keeping the original vertices and adding grid points only where a triangle is large. Grid points along a shared edge are not shared between the two triangles (each triangle gets its own), which leaves T-junctions — harmless for a colour map, and it keeps the refinement trivially local.

import type { Mesh } from "@/core/mesh/mesh";
import type { SurfaceQuery } from "./surface";

export interface DeviationField {
  positions: Float32Array;
  indices: Uint32Array;
  /** Deviation per vertex (same sign convention as compare.ts). */
  values: Float32Array;
  /** Triangle of the input mesh each output triangle came from. */
  sourceTri: Uint32Array;
}

/** Subdivide so no edge is longer than `maxEdge`, growing `maxEdge` until the result stays under `maxVertices`. */
export function refine(mesh: Mesh, maxEdge: number, maxVertices = 400_000): Omit<DeviationField, "values"> {
  const pos = mesh.positions;
  const t = mesh.indices;
  const nTri = t.length / 3;
  const longest = new Float32Array(nTri);
  for (let f = 0; f < nTri; f++) {
    let m = 0;
    for (let k = 0; k < 3; k++) {
      const a = t[3 * f + k] * 3, b = t[3 * f + ((k + 1) % 3)] * 3;
      m = Math.max(m, Math.hypot(pos[a] - pos[b], pos[a + 1] - pos[b + 1], pos[a + 2] - pos[b + 2]));
    }
    longest[f] = m;
  }
  let edge = maxEdge;
  let splits = new Uint16Array(nTri);
  for (let attempt = 0; attempt < 20; attempt++) {
    let extra = 0;
    for (let f = 0; f < nTri; f++) {
      const s = Math.min(64, Math.max(1, Math.ceil(longest[f] / edge)));
      splits[f] = s;
      extra += ((s + 1) * (s + 2)) / 2 - 3;
    }
    if (pos.length / 3 + extra <= maxVertices) break;
    edge *= 1.5;
    splits = new Uint16Array(nTri);
  }

  const outPos: number[] = Array.from(pos);
  const outIdx: number[] = [];
  const outSrc: number[] = [];
  for (let f = 0; f < nTri; f++) {
    const s = splits[f] || 1;
    const a = t[3 * f], b = t[3 * f + 1], c = t[3 * f + 2];
    if (s === 1) {
      outIdx.push(a, b, c);
      outSrc.push(f);
      continue;
    }
    // Grid point (i, j) = a + (i/s)(b - a) + (j/s)(c - a), i + j <= s.
    const id = new Int32Array((s + 1) * (s + 1)).fill(-1);
    const at = (i: number, j: number): number => {
      const key = i * (s + 1) + j;
      if (id[key] >= 0) return id[key];
      let v: number;
      if (i === 0 && j === 0) v = a;
      else if (i === s && j === 0) v = b;
      else if (i === 0 && j === s) v = c;
      else {
        v = outPos.length / 3;
        for (let d = 0; d < 3; d++) {
          outPos.push(pos[3 * a + d] + (i / s) * (pos[3 * b + d] - pos[3 * a + d]) + (j / s) * (pos[3 * c + d] - pos[3 * a + d]));
        }
      }
      id[key] = v;
      return v;
    };
    for (let i = 0; i < s; i++) {
      for (let j = 0; j < s - i; j++) {
        outIdx.push(at(i, j), at(i + 1, j), at(i, j + 1));
        outSrc.push(f);
        if (i + j < s - 1) {
          outIdx.push(at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
          outSrc.push(f);
        }
      }
    }
  }
  return { positions: Float32Array.from(outPos), indices: Uint32Array.from(outIdx), sourceTri: Uint32Array.from(outSrc) };
}

/**
 * Deviation at every vertex of a refined copy of `mesh` against `other`. `sign` +1 for the target (distance to the model, outside = missing), -1 for the model (minus distance to the target).
 */
export function deviationField(mesh: Mesh, other: SurfaceQuery, sign: 1 | -1, maxEdge: number, maxVertices?: number): DeviationField {
  const r = refine(mesh, maxEdge, maxVertices);
  const values = new Float32Array(r.positions.length / 3);
  for (let i = 0; i < values.length; i++) {
    const hit = other.closest(r.positions[3 * i], r.positions[3 * i + 1], r.positions[3 * i + 2]);
    values[i] = hit ? sign * hit.signed : 0;
  }
  return { ...r, values };
}
