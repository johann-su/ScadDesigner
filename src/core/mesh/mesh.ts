// The one mesh type everything passes around: an indexed triangle mesh in millimetres, optionally with a 24-bit colour per triangle (which, for a render of an instrumented project, is the source tag).

export interface Mesh {
  /** xyz per vertex. */
  positions: Float32Array;
  /** Three vertex indices per triangle, counter-clockwise seen from outside. */
  indices: Uint32Array;
  /** 24-bit RGB per triangle, -1 where the triangle has no colour. */
  triColors?: Int32Array;
}

export interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
}

export function triangleCount(m: Mesh): number {
  return m.indices.length / 3;
}

export function vertexCount(m: Mesh): number {
  return m.positions.length / 3;
}

export function bounds(m: Mesh): Bounds {
  const p = m.positions;
  if (p.length === 0) return { min: [0, 0, 0], max: [0, 0, 0] };
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = p[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max };
}

export function boundsSize(b: Bounds): [number, number, number] {
  return [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
}

export function boundsDiagonal(b: Bounds): number {
  const [x, y, z] = boundsSize(b);
  return Math.hypot(x, y, z);
}

/** Signed volume by the divergence theorem; positive for a closed, outward-wound mesh. */
export function volume(m: Mesh): number {
  const p = m.positions;
  const t = m.indices;
  let v = 0;
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i] * 3;
    const b = t[i + 1] * 3;
    const c = t[i + 2] * 3;
    v +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

/** Area of every triangle. */
export function triangleAreas(m: Mesh): Float64Array {
  const p = m.positions;
  const t = m.indices;
  const out = new Float64Array(t.length / 3);
  for (let i = 0; i < out.length; i++) {
    const a = t[3 * i] * 3;
    const b = t[3 * i + 1] * 3;
    const c = t[3 * i + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    out[i] = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }
  return out;
}

export function surfaceArea(m: Mesh): number {
  let s = 0;
  for (const a of triangleAreas(m)) s += a;
  return s;
}

/** Unit normal of every triangle (zero for degenerate ones). */
export function triangleNormals(m: Mesh): Float32Array {
  const p = m.positions;
  const t = m.indices;
  const out = new Float32Array(t.length);
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i] * 3;
    const b = t[i + 1] * 3;
    const c = t[i + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    out[i] = nx / len;
    out[i + 1] = ny / len;
    out[i + 2] = nz / len;
  }
  return out;
}

/** Edges used by other than exactly two triangles — zero for a closed (watertight) mesh. */
export function openEdgeCount(m: Mesh): number {
  const t = m.indices;
  const n = vertexCount(m);
  const counts = new Map<number, number>();
  for (let i = 0; i < t.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const a = t[i + k];
      const b = t[i + ((k + 1) % 3)];
      const key = a < b ? a * n + b : b * n + a;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  let open = 0;
  for (const c of counts.values()) if (c !== 2) open++;
  return open;
}

/**
 * Merge vertices with identical coordinates (STL stores every triangle's corners separately) and drop triangles that collapse. Uses an open-addressing table on the float bits, so a million-triangle scan welds in well under a second.
 */
export function weld(positions: Float32Array, indices?: Uint32Array, triColors?: Int32Array): Mesh {
  const inCount = positions.length / 3;
  // + 0 turns -0 into 0, so the two compare equal bit for bit.
  const pos = Float32Array.from(positions, (v) => v + 0);
  const bits = new Uint32Array(pos.buffer);
  let size = 1;
  while (size < inCount * 2) size <<= 1;
  const table = new Int32Array(size).fill(-1);
  const remap = new Uint32Array(inCount);
  const out = new Float32Array(positions.length);
  const outBits = new Uint32Array(out.buffer);
  let count = 0;
  for (let i = 0; i < inCount; i++) {
    const x = bits[3 * i], y = bits[3 * i + 1], z = bits[3 * i + 2];
    let h = (Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77) ^ Math.imul(z, 0xc2b2ae3d)) >>> 0;
    h &= size - 1;
    for (;;) {
      const slot = table[h];
      if (slot < 0) {
        table[h] = count;
        out[3 * count] = pos[3 * i];
        out[3 * count + 1] = pos[3 * i + 1];
        out[3 * count + 2] = pos[3 * i + 2];
        remap[i] = count++;
        break;
      }
      if (outBits[3 * slot] === x && outBits[3 * slot + 1] === y && outBits[3 * slot + 2] === z) {
        remap[i] = slot;
        break;
      }
      h = (h + 1) & (size - 1);
    }
  }
  const src = indices ?? identity(inCount);
  const tri = new Uint32Array(src.length);
  const colors = triColors ? new Int32Array(src.length / 3) : undefined;
  let kept = 0;
  for (let i = 0; i < src.length; i += 3) {
    const a = remap[src[i]], b = remap[src[i + 1]], c = remap[src[i + 2]];
    if (a === b || b === c || a === c) continue;
    if (colors) colors[kept] = triColors![i / 3];
    tri[3 * kept] = a;
    tri[3 * kept + 1] = b;
    tri[3 * kept + 2] = c;
    kept++;
  }
  return {
    positions: out.slice(0, count * 3),
    indices: tri.slice(0, kept * 3),
    ...(colors ? { triColors: colors.slice(0, kept) } : {}),
  };
}

function identity(n: number): Uint32Array {
  const a = new Uint32Array(n);
  for (let i = 0; i < n; i++) a[i] = i;
  return a;
}

/** Apply a 4x4 column-major matrix (three.js layout) to a copy of the mesh. */
export function transformMesh(m: Mesh, e: ArrayLike<number>): Mesh {
  const p = m.positions;
  const out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    out[i] = e[0] * x + e[4] * y + e[8] * z + e[12];
    out[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
    out[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
  }
  // A mirroring transform turns the winding inside out.
  const det =
    e[0] * (e[5] * e[10] - e[9] * e[6]) - e[4] * (e[1] * e[10] - e[9] * e[2]) + e[8] * (e[1] * e[6] - e[5] * e[2]);
  let indices = m.indices;
  if (det < 0) {
    indices = new Uint32Array(m.indices);
    for (let i = 0; i < indices.length; i += 3) {
      const t = indices[i + 1];
      indices[i + 1] = indices[i + 2];
      indices[i + 2] = t;
    }
  }
  return { positions: out, indices, ...(m.triColors ? { triColors: m.triColors } : {}) };
}
