// 3MF in: every build item flattened into one mesh in millimetres, with each triangle's display colour. OpenSCAD writes the colour of a tagged render as base materials (one <base displaycolor> per distinct colour, referenced by the triangles' p1), which is how source tags come back from a render. Slicer 3MFs (Bambu, Prusa, Orca) keep their objects in separate model files referenced through the production extension's p:path, with transforms on components and build items; those are followed too.
//
// The XML is scanned with regular expressions rather than a DOM parser: it has to run in a worker and in Node, and a 3MF of a million triangles is a 100 MB document that a DOM would triple.

import { unzipSync } from "fflate";
import type { Mesh } from "./mesh";
import { transformMesh, weld } from "./mesh";

type Mat4 = number[];

interface ObjectDef {
  mesh?: { positions: number[]; indices: number[]; colors: number[] };
  components: { objectId: string; path?: string; transform: Mat4 }[];
}

interface ModelFile {
  objects: Map<string, ObjectDef>;
  items: { objectId: string; path?: string; transform: Mat4 }[];
  scale: number;
}

const UNIT_MM: Record<string, number> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function parse3mf(bytes: Uint8Array): Mesh {
  const entries = unzipSync(bytes, { filter: (f) => f.name.endsWith(".model") || f.name === "_rels/.rels" });
  const text = (name: string) => {
    const data = entries[name.replace(/^\//, "")];
    return data ? new TextDecoder().decode(data) : undefined;
  };
  const rels = text("_rels/.rels");
  const rootPath = (rels && /Target="([^"]+\.model)"/i.exec(rels)?.[1]) || "/3D/3dmodel.model";

  const cache = new Map<string, ModelFile>();
  const load = (path: string): ModelFile | undefined => {
    const key = path.replace(/^\//, "");
    if (!cache.has(key)) {
      const xml = text(key);
      if (xml === undefined) return undefined;
      cache.set(key, parseModel(xml));
    }
    return cache.get(key);
  };

  const root = load(rootPath);
  if (!root) throw new Error("3MF has no 3D model part");

  const parts: Mesh[] = [];
  const emit = (file: ModelFile, filePath: string, objectId: string, transform: Mat4, depth: number) => {
    if (depth > 16) throw new Error("3MF components nest too deeply");
    const obj = file.objects.get(objectId);
    if (!obj) return;
    if (obj.mesh && obj.mesh.indices.length > 0) {
      const local: Mesh = {
        positions: Float32Array.from(obj.mesh.positions, (v) => v * file.scale),
        indices: Uint32Array.from(obj.mesh.indices),
        triColors: Int32Array.from(obj.mesh.colors),
      };
      parts.push(transformMesh(local, transform));
    }
    for (const c of obj.components) {
      const targetPath = c.path ?? filePath;
      const target = c.path ? load(c.path) : file;
      if (!target) continue;
      emit(target, targetPath, c.objectId, multiply(transform, scaleTranslation(c.transform, file.scale)), depth + 1);
    }
  };
  for (const item of root.items) {
    const file = item.path ? load(item.path) : root;
    if (!file) continue;
    emit(file, item.path ?? rootPath, item.objectId, scaleTranslation(item.transform, root.scale), 0);
  }
  return merge(parts);
}

function parseModel(xml: string): ModelFile {
  const unit = /<model\b[^>]*\bunit="([^"]+)"/.exec(xml)?.[1] ?? "millimeter";
  const scale = UNIT_MM[unit] ?? 1;
  const objects = new Map<string, ObjectDef>();
  const items: ModelFile["items"] = [];
  // Colour groups by resource id: base materials and colour groups both resolve to a list of RGB values.
  const groups = new Map<string, number[]>();

  const tagRe = /<(\/?)([A-Za-z_][\w:.-]*)((?:[^>"]|"[^"]*")*?)(\/?)>/g;
  let currentGroup: number[] | null = null;
  let current: ObjectDef | null = null;
  let objectPid: string | undefined;
  let objectPindex: number | undefined;
  for (let m = tagRe.exec(xml); m; m = tagRe.exec(xml)) {
    const closing = m[1] === "/";
    const name = m[2].includes(":") ? m[2].slice(m[2].indexOf(":") + 1) : m[2];
    const attrs = m[3];
    if (closing) {
      if (name === "object") current = null;
      else if (name === "basematerials" || name === "colorgroup") currentGroup = null;
      continue;
    }
    switch (name) {
      case "vertex":
        current?.mesh?.positions.push(num(attrs, "x"), num(attrs, "y"), num(attrs, "z"));
        break;
      case "triangle": {
        if (!current?.mesh) break;
        current.mesh.indices.push(int(attrs, "v1"), int(attrs, "v2"), int(attrs, "v3"));
        const pid = attr(attrs, "pid") ?? objectPid;
        const p1 = attr(attrs, "p1");
        const index = p1 !== undefined ? Number(p1) : objectPindex;
        const group = pid !== undefined ? groups.get(pid) : undefined;
        current.mesh.colors.push(group && index !== undefined ? (group[index] ?? -1) : -1);
        break;
      }
      case "basematerials":
      case "colorgroup": {
        const id = attr(attrs, "id");
        currentGroup = [];
        if (id !== undefined) groups.set(id, currentGroup);
        break;
      }
      case "base":
        currentGroup?.push(parseColor(attr(attrs, "displaycolor")));
        break;
      case "color":
        currentGroup?.push(parseColor(attr(attrs, "color")));
        break;
      case "object": {
        const id = attr(attrs, "id") ?? "";
        current = { components: [] };
        objects.set(id, current);
        objectPid = attr(attrs, "pid");
        const pindex = attr(attrs, "pindex");
        objectPindex = pindex !== undefined ? Number(pindex) : objectPid !== undefined ? 0 : undefined;
        break;
      }
      case "mesh":
        if (current) current.mesh = { positions: [], indices: [], colors: [] };
        break;
      case "component":
        current?.components.push({
          objectId: attr(attrs, "objectid") ?? "",
          path: attr(attrs, "path"),
          transform: parseTransform(attr(attrs, "transform")),
        });
        break;
      case "item":
        items.push({
          objectId: attr(attrs, "objectid") ?? "",
          path: attr(attrs, "path"),
          transform: parseTransform(attr(attrs, "transform")),
        });
        break;
    }
  }
  return { objects, items, scale };
}

const attrRes = new Map<string, RegExp>();

function attr(attrs: string, name: string): string | undefined {
  let re = attrRes.get(name);
  if (!re) {
    // Namespaced attributes (p:path) are matched by their local name.
    re = new RegExp(`(?:^|\\s)(?:[\\w.-]+:)?${name}\\s*=\\s*"([^"]*)"`);
    attrRes.set(name, re);
  }
  return re.exec(attrs)?.[1];
}

function num(attrs: string, name: string): number {
  return Number(attr(attrs, name) ?? 0);
}

function int(attrs: string, name: string): number {
  return parseInt(attr(attrs, name) ?? "0", 10);
}

function parseColor(value: string | undefined): number {
  if (!value || !value.startsWith("#") || value.length < 7) return -1;
  const rgb = parseInt(value.slice(1, 7), 16);
  return Number.isNaN(rgb) ? -1 : rgb;
}

/** 3MF's 12-number row-vector matrix, as a column-major 4x4. */
function parseTransform(value: string | undefined): Mat4 {
  if (!value) return IDENTITY;
  const v = value.trim().split(/\s+/).map(Number);
  if (v.length !== 12 || v.some((x) => !Number.isFinite(x))) return IDENTITY;
  return [v[0], v[1], v[2], 0, v[3], v[4], v[5], 0, v[6], v[7], v[8], 0, v[9], v[10], v[11], 1];
}

/** Model units apply to translations as well as coordinates. */
function scaleTranslation(t: Mat4, scale: number): Mat4 {
  if (scale === 1) return t;
  const out = t.slice();
  out[12] *= scale;
  out[13] *= scale;
  out[14] *= scale;
  return out;
}

function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function merge(parts: Mesh[]): Mesh {
  let vCount = 0;
  let tCount = 0;
  for (const p of parts) {
    vCount += p.positions.length;
    tCount += p.indices.length;
  }
  const positions = new Float32Array(vCount);
  const indices = new Uint32Array(tCount);
  const triColors = new Int32Array(tCount / 3);
  let vo = 0;
  let to = 0;
  for (const p of parts) {
    positions.set(p.positions, vo);
    for (let i = 0; i < p.indices.length; i++) indices[to + i] = p.indices[i] + vo / 3;
    triColors.set(p.triColors ?? new Int32Array(p.indices.length / 3).fill(-1), to / 3);
    vo += p.positions.length;
    to += p.indices.length;
  }
  // Separate objects may share coordinates; welding joins them where they touch, as one mesh should.
  return weld(positions, indices, triColors);
}
