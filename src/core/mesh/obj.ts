// Wavefront OBJ geometry (v and f only; normals, texture coordinates, groups and materials are ignored). Polygons are fan-triangulated; negative indices count back from the last vertex, as the format allows.

import { weld, type Mesh } from "./mesh";

export function parseObj(text: string): Mesh {
  const verts: number[] = [];
  const tris: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("v ")) {
      const [, x, y, z] = line.split(/\s+/);
      verts.push(Number(x), Number(y), Number(z));
    } else if (line.startsWith("f ")) {
      const count = verts.length / 3;
      const idx = line
        .split(/\s+/)
        .slice(1)
        .map((tok) => {
          const i = parseInt(tok.split("/")[0], 10);
          return i < 0 ? count + i : i - 1;
        })
        .filter((i) => Number.isInteger(i) && i >= 0 && i < count);
      for (let k = 1; k + 1 < idx.length; k++) tris.push(idx[0], idx[k], idx[k + 1]);
    }
  }
  return weld(Float32Array.from(verts), Uint32Array.from(tris));
}
