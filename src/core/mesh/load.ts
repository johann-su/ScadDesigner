// Open any supported mesh file by name.

import type { Mesh } from "./mesh";
import { parseObj } from "./obj";
import { parseStl } from "./stl";
import { parse3mf } from "./threemf";

export const MESH_EXTENSIONS = [".stl", ".3mf", ".obj"];

export function isMeshFile(name: string): boolean {
  const lower = name.toLowerCase();
  return MESH_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function loadMesh(name: string, bytes: Uint8Array): Mesh {
  const lower = name.toLowerCase();
  let mesh: Mesh;
  if (lower.endsWith(".3mf")) mesh = parse3mf(bytes);
  else if (lower.endsWith(".obj")) mesh = parseObj(new TextDecoder().decode(bytes));
  else if (lower.endsWith(".stl")) mesh = parseStl(bytes);
  else throw new Error(`Unsupported mesh format: ${name} (use ${MESH_EXTENSIONS.join(", ")})`);
  if (mesh.indices.length === 0) throw new Error(`${name} contains no triangles`);
  return mesh;
}
