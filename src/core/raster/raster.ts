// A small software rasterizer for pictures an agent can look at: orthographic views of the model and the target (solid, ghosted or colour-mapped), with feature edges, optionally cut open at a plane with the cut faces hatched, and 2D plots of sections. It runs anywhere — Node with no GPU, a worker — so headless tools return the same pictures the app would show. Rendered at 2x and box-filtered down for anti-aliasing.

import { bounds as meshBounds, triangleNormals, type Bounds } from "@/core/mesh/mesh";
import type { RGB } from "@/core/colormap";
import { CREASE_DEG } from "@/core/analysis/feature";

export type Vec3 = [number, number, number];
export type ViewName = "iso" | "top" | "bottom" | "front" | "back" | "left" | "right";

export interface Layer {
  positions: Float32Array;
  indices: Uint32Array;
  /** rgb per vertex, interpolated across triangles. */
  vertexColors?: Float32Array;
  /** rgb per triangle. */
  triColors?: Float32Array;
  color?: RGB;
  /** Below 1 the layer is drawn as a see-through ghost over the opaque ones. */
  opacity?: number;
  /** Outline creases and open edges. */
  edges?: boolean;
  /** Take the edges from this mesh instead — the unrefined original of a colour-mapped layer, whose refinement grid is no feature. */
  edgeSource?: { positions: Float32Array; indices: Uint32Array };
  /** Triangles tinted in a colour (what a note is on, as the browser lights it): per triangle 0 for none or 1 + an index into `colors`. */
  tint?: { tris: Uint8Array | Uint16Array; colors: RGB[] };
  /** Under a clip, the colour of the cut face seen through each triangle from inside (rgb per triangle): one per solid piece, so a cut face is one colour whatever surface lies behind it. Without it, the triangle's own colour. */
  capColors?: Float32Array;
}

/** A polyline drawn over the picture in a dark casing (an edge a note is on); where a surface hides it, it is drawn faded, or not at all with `behind: "hidden"`. */
export interface Line {
  points: Vec3[];
  color: RGB;
  behind?: "faded" | "hidden";
}

export interface RenderSpec {
  view: ViewName | Vec3;
  width: number;
  height: number;
  /** Region to frame (default: everything drawn). */
  fit?: Bounds;
  background?: RGB;
  /** Share of the image left empty around the framed region (default 0.06). */
  margin?: number;
  /** Numbered pins on the surface (notes); one behind the part is drawn faded. */
  pins?: Pin[];
  lines?: Line[];
  /** Cut everything away on one side of a plane — where normal · p > offset — and show the cut faces hatched in each part's colour: the inside of interlocking parts and mechanisms. */
  clip?: {
    normal: Vec3;
    offset: number;
    /** Parts' sections at the plane, each a list of closed loops on it (even-odd: outlines and holes): where two or more cover the same spot they overlap, drawn red and cross-hatched. */
    overlaps?: Vec3[][][];
  };
}

export interface Pin {
  at: Vec3;
  /** Digits; other characters are left out. */
  label: string;
  color: RGB;
}

export interface Image {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

interface Camera {
  /** Unit vector from the scene towards the eye. */
  w: Vec3;
  u: Vec3;
  v: Vec3;
}

const VIEW_DIRS: Record<ViewName, { w: Vec3; up: Vec3 }> = {
  // OpenSCAD's default angle: from the front right, above.
  iso: { w: [0.55, -0.7, 0.45], up: [0, 0, 1] },
  top: { w: [0, 0, 1], up: [0, 1, 0] },
  bottom: { w: [0, 0, -1], up: [0, -1, 0] },
  front: { w: [0, -1, 0], up: [0, 0, 1] },
  back: { w: [0, 1, 0], up: [0, 0, 1] },
  left: { w: [-1, 0, 0], up: [0, 0, 1] },
  right: { w: [1, 0, 0], up: [0, 0, 1] },
};

export function cameraFor(view: ViewName | Vec3): Camera {
  const spec = typeof view === "string" ? VIEW_DIRS[view] : { w: view, up: Math.abs(view[2]) > 0.95 * Math.hypot(...view) ? ([0, 1, 0] as Vec3) : ([0, 0, 1] as Vec3) };
  const w = normalize(spec.w);
  const u = normalize(cross(spec.up, w));
  const v = cross(w, u);
  return { w, u, v };
}

const SS = 2;

export function renderLayers(layers: Layer[], spec: RenderSpec): Image {
  const W = spec.width * SS;
  const H = spec.height * SS;
  const cam = cameraFor(spec.view);
  const bg = spec.background ?? [0.97, 0.97, 0.98];

  // Frame: project the region's corners.
  const region = spec.fit ?? unionBounds(layers.map((l) => meshBounds({ positions: l.positions, indices: l.indices })));
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  for (const x of [region.min[0], region.max[0]]) for (const y of [region.min[1], region.max[1]]) for (const z of [region.min[2], region.max[2]]) {
    const px = x * cam.u[0] + y * cam.u[1] + z * cam.u[2];
    const py = x * cam.v[0] + y * cam.v[1] + z * cam.v[2];
    xmin = Math.min(xmin, px);
    xmax = Math.max(xmax, px);
    ymin = Math.min(ymin, py);
    ymax = Math.max(ymax, py);
  }
  const margin = spec.margin ?? 0.06;
  const scale = Math.min((W * (1 - 2 * margin)) / (xmax - xmin || 1), (H * (1 - 2 * margin)) / (ymax - ymin || 1));
  const xc = (xmin + xmax) / 2;
  const yc = (ymin + ymax) / 2;
  const toScreen = (x: number, y: number, z: number): Vec3 => {
    const px = x * cam.u[0] + y * cam.u[1] + z * cam.u[2];
    const py = x * cam.v[0] + y * cam.v[1] + z * cam.v[2];
    const pz = x * cam.w[0] + y * cam.w[1] + z * cam.w[2];
    return [W / 2 + (px - xc) * scale, H / 2 - (py - yc) * scale, pz];
  };

  const light1 = normalize([cam.w[0] + 0.35 * cam.u[0] + 0.6 * cam.v[0], cam.w[1] + 0.35 * cam.u[1] + 0.6 * cam.v[1], cam.w[2] + 0.35 * cam.u[2] + 0.6 * cam.v[2]]);
  const light2 = normalize([cam.w[0] - 0.7 * cam.u[0] - 0.2 * cam.v[0], cam.w[1] - 0.7 * cam.u[1] - 0.2 * cam.v[1], cam.w[2] - 0.7 * cam.u[2] - 0.2 * cam.v[2]]);

  const depth = new Float32Array(W * H).fill(-Infinity);
  const color = new Float32Array(W * H * 3);
  for (let i = 0; i < W * H; i++) color.set(bg, 3 * i);
  const ghostDepth = new Float32Array(W * H).fill(-Infinity);
  const ghostColor = new Float32Array(W * H * 4);
  const clip = spec.clip;
  /** How far a point is on the cut-away side of the plane (positive: cut away). */
  const cutSide = clip ? (x: number, y: number, z: number) => clip.normal[0] * x + clip.normal[1] * y + clip.normal[2] * z - clip.offset : null;
  // The depth of the cut plane at a pixel (the view is orthographic and u, v, w orthonormal): a cut face lies there, so edges and pins behind it stay hidden.
  const nu = clip ? dot(clip.normal, cam.u) : 0, nv = clip ? dot(clip.normal, cam.v) : 0, nw = clip ? dot(clip.normal, cam.w) : 0;
  const planeDepth = (sx: number, sy: number, fallback: number) => {
    if (!clip || Math.abs(nw) < 1e-6) return fallback;
    const a = xc + (sx - W / 2) / scale, b = yc - (sy - H / 2) / scale;
    return Math.max(fallback, (clip.offset - a * nu - b * nv) / nw);
  };
  // Per layer, its own nearest surface at each pixel: where that is a face seen from inside, the ray went into the solid through the cut, and the pixel shows its cut face — whatever another part (overlapping it) has inside.
  const ownDepth = clip ? new Float32Array(W * H) : null;
  const ownTri = clip ? new Int32Array(W * H) : null;

  const drawLayer = (layer: Layer, ghost: boolean) => {
    const pos = layer.positions;
    const idx = layer.indices;
    const normals = triangleNormals({ positions: pos, indices: idx });
    const zbuf = ghost ? ghostDepth : depth;
    const nv = pos.length / 3;
    const screen = new Float32Array(nv * 3);
    for (let i = 0; i < nv; i++) screen.set(toScreen(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]), 3 * i);
    const base = layer.color ?? [0.75, 0.76, 0.8];
    // Per vertex, how far it lies on the cut-away side; interpolated per pixel like depth (exact in an orthographic view).
    const side = cutSide ? Float32Array.from({ length: nv }, (_, i) => cutSide(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2])) : null;
    const own = side && !ghost;
    if (own) {
      ownDepth!.fill(-Infinity);
      ownTri!.fill(0);
    }
    for (let f = 0; f < idx.length / 3; f++) {
      const a = idx[3 * f], b = idx[3 * f + 1], c = idx[3 * f + 2];
      const x0 = screen[3 * a], y0 = screen[3 * a + 1], z0 = screen[3 * a + 2];
      const x1 = screen[3 * b], y1 = screen[3 * b + 1], z1 = screen[3 * b + 2];
      const x2 = screen[3 * c], y2 = screen[3 * c + 1], z2 = screen[3 * c + 2];
      const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      if (Math.abs(area) < 1e-9) continue;
      const s0 = side ? side[a] : 0, s1 = side ? side[b] : 0, s2 = side ? side[c] : 0;
      if (side && s0 > 0 && s1 > 0 && s2 > 0) continue;
      const partlyCut = side !== null && (s0 > 0 || s1 > 0 || s2 > 0);
      let nx = normals[3 * f], ny = normals[3 * f + 1], nz = normals[3 * f + 2];
      // Looking at the inside of a solid: through a cut, that is the cut face.
      const inside = nx * cam.w[0] + ny * cam.w[1] + nz * cam.w[2] < 0;
      if (inside && side && ghost) continue;
      const cap = inside && side !== null;
      if (inside) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      const shade = 0.36 + 0.56 * Math.max(0, nx * light1[0] + ny * light1[1] + nz * light1[2]) + 0.16 * Math.max(0, nx * light2[0] + ny * light2[1] + nz * light2[2]);
      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
      const maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
      const maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)));
      const vc = layer.vertexColors;
      const tc = layer.triColors;
      for (let py = minY; py <= maxY; py++) {
        const sy = py + 0.5;
        for (let px = minX; px <= maxX; px++) {
          const sx = px + 0.5;
          const w0 = ((x1 - sx) * (y2 - sy) - (x2 - sx) * (y1 - sy)) / area;
          const w1 = ((x2 - sx) * (y0 - sy) - (x0 - sx) * (y2 - sy)) / area;
          const w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          if (partlyCut && w0 * s0 + w1 * s1 + w2 * s2 > 0) continue;
          const z = w0 * z0 + w1 * z1 + w2 * z2;
          const p = py * W + px;
          if (own && z > ownDepth![p]) {
            ownDepth![p] = z;
            ownTri![p] = cap ? -(f + 1) : f + 1;
          }
          if (cap) continue;
          if (z <= zbuf[p]) continue;
          zbuf[p] = z;
          let r: number, g: number, bl: number;
          if (vc) {
            r = w0 * vc[3 * a] + w1 * vc[3 * b] + w2 * vc[3 * c];
            g = w0 * vc[3 * a + 1] + w1 * vc[3 * b + 1] + w2 * vc[3 * c + 1];
            bl = w0 * vc[3 * a + 2] + w1 * vc[3 * b + 2] + w2 * vc[3 * c + 2];
          } else if (tc) {
            r = tc[3 * f];
            g = tc[3 * f + 1];
            bl = tc[3 * f + 2];
          } else {
            [r, g, bl] = base;
          }
          const tinted = layer.tint?.tris[f];
          if (tinted) {
            const t = layer.tint!.colors[tinted - 1];
            r = 0.3 * r + 0.7 * t[0];
            g = 0.3 * g + 0.7 * t[1];
            bl = 0.3 * bl + 0.7 * t[2];
          }
          if (ghost) {
            ghostColor[4 * p] = r * shade;
            ghostColor[4 * p + 1] = g * shade;
            ghostColor[4 * p + 2] = bl * shade;
            ghostColor[4 * p + 3] = layer.opacity ?? 0.35;
          } else {
            color[3 * p] = r * shade;
            color[3 * p + 1] = g * shade;
            color[3 * p + 2] = bl * shade;
          }
        }
      }
    }
    if (!own) return;
    // The cut faces, at the plane: flat and hatched, so one never reads as a lit surface.
    const cc = layer.capColors;
    const tc = layer.triColors;
    for (let p = 0; p < W * H; p++) {
      if (ownTri![p] >= 0) continue;
      const f = -ownTri![p] - 1;
      const px = p % W, py = Math.floor(p / W);
      const z = planeDepth(px + 0.5, py + 0.5, ownDepth![p]);
      if (z <= depth[p]) continue;
      depth[p] = z;
      const [cr, cg, cb] = cc ? [cc[3 * f], cc[3 * f + 1], cc[3 * f + 2]] : tc ? [tc[3 * f], tc[3 * f + 1], tc[3 * f + 2]] : base;
      const stripe = (px + py) % (6 * SS) < 2 * SS ? 0.72 : 1;
      color[3 * p] = (0.5 * cr + 0.12) * stripe;
      color[3 * p + 1] = (0.5 * cg + 0.12) * stripe;
      color[3 * p + 2] = (0.5 * cb + 0.12) * stripe;
    }
  };

  for (const layer of layers) if ((layer.opacity ?? 1) >= 1) drawLayer(layer, false);
  // Edges of opaque layers before ghosts, so a ghost in front dims them too.
  const depthSpan = depthRange(depth);
  for (const layer of layers) if ((layer.opacity ?? 1) >= 1 && layer.edges) drawEdges(layer, toScreen, depth, color, W, H, depthSpan * 0.004, [0.12, 0.13, 0.16], 0.75, cutSide);
  for (const layer of layers) if ((layer.opacity ?? 1) < 1) drawLayer(layer, true);
  // A ghost surface lying on a solid one (the target's face where the model already matches it) must not tint it: only a ghost clearly in front counts.
  const ghostBias = depthSpan * 0.002;
  for (let p = 0; p < W * H; p++) {
    if (ghostDepth[p] === -Infinity || ghostDepth[p] <= depth[p] + ghostBias) continue;
    const a = ghostColor[4 * p + 3];
    for (let k = 0; k < 3; k++) color[3 * p + k] = color[3 * p + k] * (1 - a) + ghostColor[4 * p + k] * a;
  }

  if (clip?.overlaps && clip.overlaps.length > 1) {
    // Each part's section filled into a count, even-odd by scanline; the plane must be what is seen there.
    const count = new Uint8Array(W * H);
    const inside = new Uint8Array(W * H);
    for (const loops of clip.overlaps) {
      inside.fill(0);
      const edges = loops.flatMap((loop) => loop.map((pt, i) => [toScreen(...pt), toScreen(...loop[(i + 1) % loop.length])]));
      for (let py = 0; py < H; py++) {
        const sy = py + 0.5;
        const xs: number[] = [];
        for (const [a, b] of edges) if ((a[1] <= sy) !== (b[1] <= sy)) xs.push(a[0] + ((sy - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
        xs.sort((x, y) => x - y);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          for (let px = Math.max(0, Math.ceil(xs[k] - 0.5)); px <= Math.min(W - 1, Math.floor(xs[k + 1] - 0.5)); px++) inside[py * W + px] = 1;
        }
      }
      for (let p = 0; p < W * H; p++) count[p] += inside[p];
    }
    const bias = depthSpan * 0.004;
    for (let p = 0; p < W * H; p++) {
      if (count[p] < 2) continue;
      const px = p % W, py = Math.floor(p / W);
      const at = planeDepth(px + 0.5, py + 0.5, -Infinity);
      if (depth[p] > at + bias) continue;
      const cross = (px + py) % (5 * SS) < SS || (px - py + 5 * SS * 1000) % (5 * SS) < SS;
      color.set(cross ? [0.55, 0.05, 0.05] : [0.92, 0.16, 0.14], 3 * p);
    }
  }
  if (spec.lines?.length) drawLines(spec.lines, toScreen, depth, color, W, H, depthSpan * 0.01, cutSide);
  const pins = cutSide ? spec.pins?.filter((p) => cutSide(...p.at) <= 1e-6) : spec.pins;
  if (pins?.length) drawPins(pins, toScreen, depth, color, W, H, depthSpan * 0.01);

  // Downsample.
  const out = new Uint8ClampedArray(spec.width * spec.height * 4);
  for (let y = 0; y < spec.height; y++) {
    for (let x = 0; x < spec.width; x++) {
      for (let k = 0; k < 3; k++) {
        let s = 0;
        for (let dy = 0; dy < SS; dy++) for (let dx = 0; dx < SS; dx++) s += color[3 * ((y * SS + dy) * W + x * SS + dx) + k];
        out[4 * (y * spec.width + x) + k] = Math.round((s / (SS * SS)) * 255);
      }
      out[4 * (y * spec.width + x) + 3] = 255;
    }
  }
  return { width: spec.width, height: spec.height, rgba: out };
}

function depthRange(depth: Float32Array): number {
  let lo = Infinity, hi = -Infinity;
  for (const d of depth) {
    if (d === -Infinity) continue;
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  return hi > lo ? hi - lo : 1;
}

/** Creases sharper than CREASE_DEG (where faces meet, as notes read them) and open edges, depth-tested against the opaque surfaces. */
function drawEdges(layer: Layer, toScreen: (x: number, y: number, z: number) => Vec3, depth: Float32Array, color: Float32Array, W: number, H: number, bias: number, ink: RGB, alpha: number, cutSide: ((x: number, y: number, z: number) => number) | null = null): void {
  const pos = layer.edgeSource?.positions ?? layer.positions;
  const idx = layer.edgeSource?.indices ?? layer.indices;
  const normals = triangleNormals({ positions: pos, indices: idx });
  const nv = pos.length / 3;
  const faces = new Map<number, number[]>();
  for (let f = 0; f < idx.length / 3; f++) {
    for (let k = 0; k < 3; k++) {
      const a = idx[3 * f + k], b = idx[3 * f + ((k + 1) % 3)];
      const key = a < b ? a * nv + b : b * nv + a;
      const list = faces.get(key);
      if (list) list.push(f);
      else faces.set(key, [f]);
    }
  }
  const cosLimit = Math.cos((CREASE_DEG * Math.PI) / 180);
  for (const [key, list] of faces) {
    let feature = list.length !== 2;
    if (!feature) {
      const [f, g] = list;
      const dot = normals[3 * f] * normals[3 * g] + normals[3 * f + 1] * normals[3 * g + 1] + normals[3 * f + 2] * normals[3 * g + 2];
      feature = dot < cosLimit;
    }
    if (!feature) continue;
    const a = Math.floor(key / nv), b = key % nv;
    const p0 = toScreen(pos[3 * a], pos[3 * a + 1], pos[3 * a + 2]);
    const p1 = toScreen(pos[3 * b], pos[3 * b + 1], pos[3 * b + 2]);
    const c0 = cutSide ? cutSide(pos[3 * a], pos[3 * a + 1], pos[3 * a + 2]) : 0;
    const c1 = cutSide ? cutSide(pos[3 * b], pos[3 * b + 1], pos[3 * b + 2]) : 0;
    if (c0 > 0 && c1 > 0) continue;
    const steps = Math.ceil(Math.max(Math.abs(p1[0] - p0[0]), Math.abs(p1[1] - p0[1]))) + 1;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      if (c0 + (c1 - c0) * t > 0) continue;
      const x = Math.round(p0[0] + (p1[0] - p0[0]) * t - 0.5);
      const y = Math.round(p0[1] + (p1[1] - p0[1]) * t - 0.5);
      const z = p0[2] + (p1[2] - p0[2]) * t;
      for (const [ox, oy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const px = x + ox, py = y + oy;
        if (px < 0 || py < 0 || px >= W || py >= H) continue;
        const p = py * W + px;
        if (z < depth[p] - bias) continue;
        for (let k = 0; k < 3; k++) color[3 * p + k] = color[3 * p + k] * (1 - alpha) + ink[k] * alpha;
      }
    }
  }
}

/** Lines in a dark casing, in supersampled pixels, tested against the opaque surfaces: a stretch behind a surface is drawn at under half strength. Each pass gathers how strongly every pixel is covered and blends once, so the overlapping stamps along a line don't add up. */
function drawLines(lines: Line[], toScreen: (x: number, y: number, z: number) => Vec3, depth: Float32Array, color: Float32Array, W: number, H: number, bias: number, cutSide: ((x: number, y: number, z: number) => number) | null = null): void {
  const ink: RGB = [0.11, 0.13, 0.16];
  const cover = new Float32Array(W * H);
  const which = new Int32Array(W * H);
  const stamp = (cx: number, cy: number, r: number, a: number, line: number) => {
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
      if (x < 0 || y < 0 || x >= W || y >= H || (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 > r * r) continue;
      const p = y * W + x;
      if (a > cover[p]) {
        cover[p] = a;
        which[p] = line;
      }
    }
  };
  // Casing first under every line, then the colours, so crossing lines don't cut each other's casing.
  for (const pass of [0, 1]) {
    cover.fill(0);
    lines.forEach((line, li) => {
      for (let i = 0; i + 1 < line.points.length; i++) {
        const p0 = toScreen(...line.points[i]);
        const p1 = toScreen(...line.points[i + 1]);
        // A small margin, so a line lying on the cut (the section's outline) is kept.
        const c0 = cutSide ? cutSide(...line.points[i]) - 1e-4 : 0;
        const c1 = cutSide ? cutSide(...line.points[i + 1]) - 1e-4 : 0;
        const steps = Math.ceil(Math.hypot(p1[0] - p0[0], p1[1] - p0[1])) + 1;
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          if (c0 + (c1 - c0) * t > 0) continue;
          const x = p0[0] + (p1[0] - p0[0]) * t, y = p0[1] + (p1[1] - p0[1]) * t, z = p0[2] + (p1[2] - p0[2]) * t;
          const ix = Math.floor(x), iy = Math.floor(y);
          // Hidden only when the surface is clearly in front at every pixel around: an edge is where two faces meet, and one of them is always as near as the edge.
          let around = Infinity;
          for (let dy = -SS; dy <= SS; dy += SS) for (let dx = -SS; dx <= SS; dx += SS) {
            const px = ix + dx, py = iy + dy;
            around = Math.min(around, px >= 0 && py >= 0 && px < W && py < H ? depth[py * W + px] : -Infinity);
          }
          const a = z < around - bias ? (line.behind === "hidden" ? 0 : 0.4) : 1;
          if (a === 0) continue;
          stamp(x, y, pass === 0 ? 2.6 * SS : 1.6 * SS, pass === 0 ? 0.85 * a : a, li);
        }
      }
    });
    for (let p = 0; p < W * H; p++) {
      const a = cover[p];
      if (a === 0) continue;
      const c = pass === 0 ? ink : lines[which[p]].color;
      for (let k = 0; k < 3; k++) color[3 * p + k] = color[3 * p + k] * (1 - a) + c[k] * a;
    }
  }
}

// 5×7 digits for pin labels.
const DIGITS = [
  "01110100011001110101110011000101110", "00100011000010000100001000010001110", "01110100010000100010001000100011111", "11111000100010000010000011000101110", "00010001100101010010111110001000010",
  "11111100001111000001000011000101110", "00110010001000011110100011000101110", "11111000010001000100010000100001000", "01110100011000101110100011000101110", "01110100011000101111000010001001100",
];

/** Pins drawn over the finished picture, in supersampled pixels: a dot on the spot, a leader and a numbered disc beside it. A spot hidden behind a surface is drawn at half strength. */
function drawPins(pins: Pin[], toScreen: (x: number, y: number, z: number) => Vec3, depth: Float32Array, color: Float32Array, W: number, H: number, bias: number): void {
  const px = SS;
  const ink: RGB = [0.11, 0.13, 0.16];
  const white: RGB = [1, 1, 1];
  const blend = (x: number, y: number, c: RGB, a: number) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const p = 3 * (y * W + x);
    for (let k = 0; k < 3; k++) color[p + k] = color[p + k] * (1 - a) + c[k] * a;
  };
  const disc = (cx: number, cy: number, r: number, c: RGB, a: number) => {
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
      if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r) blend(x, y, c, a);
    }
  };
  for (const pin of pins) {
    const [sx, sy, sz] = toScreen(...pin.at);
    const ix = Math.floor(sx), iy = Math.floor(sy);
    // Hidden only when every pixel around the spot has a surface clearly in front of it: the spot sits on an edge as often as not, with the face beside it nearer.
    let around = Infinity;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = ix + dx * px, y = iy + dy * px;
      around = Math.min(around, x >= 0 && y >= 0 && x < W && y < H ? depth[y * W + x] : -Infinity);
    }
    const hidden = sz < around - bias;
    const a = hidden ? 0.45 : 1;
    const digits = [...pin.label].filter((ch) => ch >= "0" && ch <= "9");
    const scale = 2 * px;
    const textW = digits.length * 5 * scale + Math.max(0, digits.length - 1) * scale;
    // Room round the digits inside the white rim: white digits touching it would merge into it.
    const r = Math.max(11 * px, textW / 2 + 5 * px);
    // Up and to the right of the spot, or mirrored where that leaves the picture.
    const off = 16 * px;
    const bx = sx + off + r < W ? sx + off : sx - off;
    const by = sy - off - r > 0 ? sy - off : sy + off;
    const steps = Math.ceil(Math.hypot(bx - sx, by - sy));
    for (let i = 0; i <= steps; i++) disc(sx + ((bx - sx) * i) / steps, sy + ((by - sy) * i) / steps, 0.8 * px, ink, 0.8 * a);
    disc(sx, sy, 3.5 * px, ink, a);
    disc(sx, sy, 2.5 * px, pin.color, a);
    disc(bx, by, r + 1 * px, ink, 0.8 * a);
    disc(bx, by, r, white, a);
    disc(bx, by, r - 1.5 * px, pin.color, a);
    const lum = 0.3 * pin.color[0] + 0.59 * pin.color[1] + 0.11 * pin.color[2];
    const text = lum > 0.55 ? ink : white;
    let x0 = Math.round(bx - textW / 2);
    const y0 = Math.round(by - 3.5 * scale);
    for (const ch of digits) {
      const bits = DIGITS[ch.charCodeAt(0) - 48];
      for (let row = 0; row < 7; row++) for (let col = 0; col < 5; col++) {
        if (bits[row * 5 + col] !== "1") continue;
        for (let y = 0; y < scale; y++) for (let x = 0; x < scale; x++) blend(x0 + col * scale + x, y0 + row * scale + y, text, a);
      }
      x0 += 6 * scale;
    }
  }
}

export interface PlotSeries {
  loops: [number, number][][];
  color: RGB;
  /** Line width in output pixels (default 2). */
  width?: number;
  closed?: boolean;
}

/** 2D line plot on a millimetre grid (1-2-5 steps), y up — for sections. */
export function plotLoops(series: PlotSeries[], width: number, height: number): Image & { grid: number; min: [number, number]; max: [number, number] } {
  const W = width * SS;
  const H = height * SS;
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  for (const s of series) for (const loop of s.loops) for (const [x, y] of loop) {
    xmin = Math.min(xmin, x);
    xmax = Math.max(xmax, x);
    ymin = Math.min(ymin, y);
    ymax = Math.max(ymax, y);
  }
  if (!Number.isFinite(xmin)) {
    xmin = ymin = -1;
    xmax = ymax = 1;
  }
  const margin = 0.08;
  const scale = Math.min((W * (1 - 2 * margin)) / (xmax - xmin || 1), (H * (1 - 2 * margin)) / (ymax - ymin || 1));
  const cx = (xmin + xmax) / 2, cy = (ymin + ymax) / 2;
  const sx = (x: number) => W / 2 + (x - cx) * scale;
  const sy = (y: number) => H / 2 - (y - cy) * scale;
  const color = new Float32Array(W * H * 3).fill(1);
  const plot = (x: number, y: number, rgb: RGB, a: number, r: number) => {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const px = Math.round(x) + dx, py = Math.round(y) + dy;
      if (px < 0 || py < 0 || px >= W || py >= H) continue;
      const p = py * W + px;
      for (let k = 0; k < 3; k++) color[3 * p + k] = color[3 * p + k] * (1 - a) + rgb[k] * a;
    }
  };
  const line = (x0: number, y0: number, x1: number, y1: number, rgb: RGB, a: number, r: number) => {
    const steps = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))) + 1;
    for (let s = 0; s <= steps; s++) plot(x0 + ((x1 - x0) * s) / steps, y0 + ((y1 - y0) * s) / steps, rgb, a, r);
  };
  // Grid.
  const span = Math.max(xmax - xmin, ymax - ymin) || 1;
  const grid = niceStep(span / 8);
  const gx0 = Math.floor((cx - W / 2 / scale) / grid) * grid;
  const gy0 = Math.floor((cy - H / 2 / scale) / grid) * grid;
  for (let gx = gx0; sx(gx) < W; gx += grid) {
    const axis = Math.abs(gx) < grid / 2;
    line(sx(gx), 0, sx(gx), H, axis ? [0.45, 0.47, 0.52] : [0.88, 0.89, 0.91], 1, axis ? 1 : 0);
  }
  for (let gy = gy0; sy(gy) > 0; gy += grid) {
    const axis = Math.abs(gy) < grid / 2;
    line(0, sy(gy), W, sy(gy), axis ? [0.45, 0.47, 0.52] : [0.88, 0.89, 0.91], 1, axis ? 1 : 0);
  }
  for (const s of series) {
    const r = Math.max(0, Math.round(((s.width ?? 2) * SS) / 2) - 1);
    for (const loop of s.loops) {
      const n = loop.length;
      const segs = s.closed === false ? n - 1 : n;
      for (let i = 0; i < segs; i++) {
        const [x0, y0] = loop[i];
        const [x1, y1] = loop[(i + 1) % n];
        line(sx(x0), sy(y0), sx(x1), sy(y1), s.color, 0.9, r);
      }
    }
  }
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    for (let k = 0; k < 3; k++) {
      let s = 0;
      for (let dy = 0; dy < SS; dy++) for (let dx = 0; dx < SS; dx++) s += color[3 * ((y * SS + dy) * W + x * SS + dx) + k];
      out[4 * (y * width + x) + k] = Math.round((s / (SS * SS)) * 255);
    }
    out[4 * (y * width + x) + 3] = 255;
  }
  return { width, height, rgba: out, grid, min: [xmin, ymin], max: [xmax, ymax] };
}

export function niceStep(raw: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

export function unionBounds(list: Bounds[]): Bounds {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const b of list) for (let k = 0; k < 3; k++) {
    min[k] = Math.min(min[k], b.min[k]);
    max[k] = Math.max(max[k], b.max[k]);
  }
  return { min, max };
}

function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
