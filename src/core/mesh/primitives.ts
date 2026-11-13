// Closed, outward-wound primitive meshes: fixtures for tests and the demo target.

import type { Mesh } from "./mesh";

export function box(min: [number, number, number], max: [number, number, number]): Mesh {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const positions = Float32Array.from([
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ]);
  // prettier-ignore
  const indices = Uint32Array.from([
    0, 2, 1, 0, 3, 2, // bottom (-z)
    4, 5, 6, 4, 6, 7, // top (+z)
    0, 1, 5, 0, 5, 4, // front (-y)
    2, 3, 7, 2, 7, 6, // back (+y)
    1, 2, 6, 1, 6, 5, // right (+x)
    3, 0, 4, 3, 4, 7, // left (-x)
  ]);
  return { positions, indices };
}

/** A z-axis cylinder (a prism with `segments` sides) standing on z0. */
export function cylinder(center: [number, number], radius: number, z0: number, z1: number, segments = 64): Mesh {
  const positions: number[] = [];
  for (const z of [z0, z1]) {
    for (let i = 0; i < segments; i++) {
      const a = (2 * Math.PI * i) / segments;
      positions.push(center[0] + radius * Math.cos(a), center[1] + radius * Math.sin(a), z);
    }
  }
  const bottomCenter = positions.length / 3;
  positions.push(center[0], center[1], z0);
  const topCenter = positions.length / 3;
  positions.push(center[0], center[1], z1);
  const indices: number[] = [];
  for (let i = 0; i < segments; i++) {
    const j = (i + 1) % segments;
    indices.push(i, j, segments + j, i, segments + j, segments + i);
    indices.push(bottomCenter, j, i);
    indices.push(topCenter, segments + i, segments + j);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** Several meshes as one (no welding — they are separate shells). */
export function combine(...meshes: Mesh[]): Mesh {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const m of meshes) {
    const offset = positions.length / 3;
    positions.push(...m.positions);
    for (const i of m.indices) indices.push(i + offset);
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}
