// STL in and out. STL has no units; callers treat it as millimetres like every slicer does.

import { weld, type Mesh } from "./mesh";

export function isBinaryStl(bytes: Uint8Array): boolean {
  if (bytes.length < 84) return false;
  const n = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
  // The size check is what decides: plenty of binary files start with "solid" in their header.
  return 84 + n * 50 === bytes.length;
}

export function parseStl(bytes: Uint8Array): Mesh {
  return isBinaryStl(bytes) ? parseBinary(bytes) : parseAscii(new TextDecoder().decode(bytes));
}

function parseBinary(bytes: Uint8Array): Mesh {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = view.getUint32(80, true);
  const positions = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) {
    const base = 84 + i * 50 + 12;
    for (let k = 0; k < 9; k++) positions[i * 9 + k] = view.getFloat32(base + k * 4, true);
  }
  return weld(positions);
}

function parseAscii(text: string): Mesh {
  const values: number[] = [];
  const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) values.push(Number(m[1]), Number(m[2]), Number(m[3]));
  const usable = values.length - (values.length % 9);
  return weld(Float32Array.from(values.slice(0, usable)));
}

export function writeBinaryStl(m: Mesh): Uint8Array {
  const n = m.indices.length / 3;
  const out = new Uint8Array(84 + n * 50);
  const view = new DataView(out.buffer);
  new TextEncoder().encodeInto("binary STL from ScadDesigner", out);
  view.setUint32(80, n, true);
  const p = m.positions;
  for (let i = 0; i < n; i++) {
    const a = m.indices[3 * i] * 3, b = m.indices[3 * i + 1] * 3, c = m.indices[3 * i + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    const base = 84 + i * 50;
    const floats = [nx, ny, nz, p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2], p[c], p[c + 1], p[c + 2]];
    for (let k = 0; k < 12; k++) view.setFloat32(base + k * 4, floats[k], true);
  }
  return out;
}
