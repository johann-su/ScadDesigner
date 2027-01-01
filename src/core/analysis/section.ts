// Cross-sections: a mesh cut by a plane, as closed 2D loops in the plane's own coordinates, and each loop read as what OpenSCAD would write for it — a circle(), a square() or a polygon(). This is the measuring tool agents lean on most: a slice through the target gives the outline to extrude and the holes to subtract, with numbers.
//
// Segments are chained by the mesh edge they cross, not by matching float endpoints, so a welded mesh always gives closed loops. Vertices lying exactly on the plane are nudged off it (OpenSCAD parts put whole faces on round heights, which is exactly where people cut).

import { triangleNormals, type Mesh } from "@/core/mesh/mesh";

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

export interface Plane {
  origin: Vec3;
  normal: Vec3;
}

export interface SectionFrame {
  origin: Vec3;
  normal: Vec3;
  /** In-plane axes: a 2D point (a, b) is origin + a·u + b·v. */
  u: Vec3;
  v: Vec3;
}

export type LoopShape =
  | { kind: "circle"; center: Vec2; r: number; residual: number }
  | { kind: "rectangle"; min: Vec2; max: Vec2 }
  | { kind: "polygon"; points: Vec2[] };

export interface SectionLoop {
  points: Vec2[];
  /** Signed area: positive counter-clockwise (material outline), negative clockwise (a hole) — for a closed, outward-wound mesh. */
  area: number;
  closed: boolean;
  shape: LoopShape;
}

export interface Section {
  frame: SectionFrame;
  loops: SectionLoop[];
}

/** The plane perpendicular to a world axis at `at`, with the in-plane axes a person expects: top view (x, y), front view (x, z), side view (y, z). */
export function axisPlane(axis: "x" | "y" | "z", at: number): SectionFrame {
  if (axis === "z") return { origin: [0, 0, at], normal: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] };
  if (axis === "y") return { origin: [0, at, 0], normal: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] };
  return { origin: [at, 0, 0], normal: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1] };
}

export function frameFor(plane: Plane): SectionFrame {
  const n = normalize(plane.normal);
  const helper: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = normalize(cross(helper, n));
  const v = cross(n, u);
  return { origin: plane.origin, normal: n, u, v };
}

export function sectionMesh(mesh: Mesh, frame: SectionFrame, opts: { simplify?: number } = {}): Section {
  const pos = mesh.positions;
  const t = mesh.indices;
  const nv = pos.length / 3;
  const [ox, oy, oz] = frame.origin;
  const [nx, ny, nz] = frame.normal;
  const dist = new Float64Array(nv);
  for (let i = 0; i < nv; i++) {
    const d = (pos[3 * i] - ox) * nx + (pos[3 * i + 1] - oy) * ny + (pos[3 * i + 2] - oz) * nz;
    dist[i] = d === 0 ? 1e-9 : d;
  }
  const faceN = triangleNormals(mesh);
  const edgeKey = (a: number, b: number) => (a < b ? a * nv + b : b * nv + a);
  const pointOf = new Map<number, Vec2>();
  const point = (a: number, b: number): Vec2 => {
    const key = edgeKey(a, b);
    let p = pointOf.get(key);
    if (!p) {
      const s = dist[a] / (dist[a] - dist[b]);
      const x = pos[3 * a] + s * (pos[3 * b] - pos[3 * a]) - ox;
      const y = pos[3 * a + 1] + s * (pos[3 * b + 1] - pos[3 * a + 1]) - oy;
      const z = pos[3 * a + 2] + s * (pos[3 * b + 2] - pos[3 * a + 2]) - oz;
      p = [x * frame.u[0] + y * frame.u[1] + z * frame.u[2], x * frame.v[0] + y * frame.v[1] + z * frame.v[2]];
      pointOf.set(key, p);
    }
    return p;
  };

  // Directed segments edge→edge, oriented so material is on the left (counter-clockwise outlines).
  const next = new Map<number, number>();
  for (let f = 0; f < t.length / 3; f++) {
    const idx = [t[3 * f], t[3 * f + 1], t[3 * f + 2]];
    const crossing: number[][] = [];
    for (let k = 0; k < 3; k++) {
      const a = idx[k], b = idx[(k + 1) % 3];
      if (dist[a] > 0 !== dist[b] > 0) crossing.push([a, b]);
    }
    if (crossing.length !== 2) continue;
    let [e0, e1] = crossing;
    const p0 = point(e0[0], e0[1]);
    const p1 = point(e1[0], e1[1]);
    // Run along normal(plane) x normal(face): counter-clockwise around material, seen from the plane's normal side.
    const fx = faceN[3 * f], fy = faceN[3 * f + 1], fz = faceN[3 * f + 2];
    const dx = ny * fz - nz * fy, dy = nz * fx - nx * fz, dz = nx * fy - ny * fx;
    const du = dx * frame.u[0] + dy * frame.u[1] + dz * frame.u[2];
    const dv = dx * frame.v[0] + dy * frame.v[1] + dz * frame.v[2];
    if ((p1[0] - p0[0]) * du + (p1[1] - p0[1]) * dv < 0) [e0, e1] = [e1, e0];
    next.set(edgeKey(e0[0], e0[1]), edgeKey(e1[0], e1[1]));
  }

  const loops: SectionLoop[] = [];
  const visited = new Set<number>();
  for (const startKey of next.keys()) {
    if (visited.has(startKey)) continue;
    const keys: number[] = [];
    let key: number | undefined = startKey;
    let closed = false;
    while (key !== undefined && !visited.has(key)) {
      visited.add(key);
      keys.push(key);
      key = next.get(key);
      if (key === startKey) closed = true;
    }
    if (keys.length < 2) continue;
    let points = keys.map((k) => pointOf.get(k)!);
    if (opts.simplify && opts.simplify > 0) points = simplifyClosed(points, opts.simplify);
    const area = signedArea(points);
    loops.push({ points, area, closed, shape: describeLoop(points, closed) });
  }
  loops.sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  return { frame, loops };
}

export function signedArea(points: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % points.length];
    s += x0 * y1 - x1 * y0;
  }
  return s / 2;
}

/** Read a loop as a circle or an axis-aligned rectangle when it is one, within a small tolerance. */
export function describeLoop(points: Vec2[], closed = true): LoopShape {
  if (closed && points.length >= 8) {
    const fit = fitCircle(points);
    if (fit && fit.residual <= Math.max(0.002 * fit.r, 0.005)) {
      return { kind: "circle", center: [round(fit.cx), round(fit.cy)], r: round(fit.r), residual: fit.residual };
    }
  }
  if (closed) {
    const corners = simplifyClosed(points, 1e-4);
    if (corners.length === 4) {
      const xs = corners.map((p) => p[0]);
      const ys = corners.map((p) => p[1]);
      const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
      const onEdge = (v: number, a: number, b: number) => Math.abs(v - a) < 1e-4 || Math.abs(v - b) < 1e-4;
      if (corners.every(([x, y]) => onEdge(x, minX, maxX) && onEdge(y, minY, maxY))) {
        return { kind: "rectangle", min: [round(minX), round(minY)], max: [round(maxX), round(maxY)] };
      }
    }
  }
  return { kind: "polygon", points: points.map(([x, y]) => [round(x), round(y)] as Vec2) };
}

/** Algebraic (Kåsa) circle fit; residual is the largest radial error. */
export function fitCircle(points: Vec2[]): { cx: number; cy: number; r: number; residual: number } | null {
  const n = points.length;
  let mx = 0, my = 0;
  for (const [x, y] of points) {
    mx += x;
    my += y;
  }
  mx /= n;
  my /= n;
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const [x, y] of points) {
    const u = x - mx, v = y - my;
    suu += u * u;
    svv += v * v;
    suv += u * v;
    suuu += u * u * u;
    svvv += v * v * v;
    suvv += u * v * v;
    svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-12) return null;
  const bu = 0.5 * (suuu + suvv);
  const bv = 0.5 * (svvv + svuu);
  const uc = (bu * svv - bv * suv) / det;
  const vc = (svv === 0 ? 0 : (suu * bv - suv * bu) / det);
  const cx = mx + uc, cy = my + vc;
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n);
  let residual = 0;
  for (const [x, y] of points) residual = Math.max(residual, Math.abs(Math.hypot(x - cx, y - cy) - r));
  return { cx, cy, r, residual };
}

/** A closed loop with at most `max` points: simplified with a tolerance that starts at `epsilon` and grows until it fits. `epsilon` in the result is the tolerance used (every dropped point lies within it of the outline), 0 when the loop already fitted. Corners survive, unlike taking every n-th point. */
export function simplifyToCount(points: Vec2[], max: number, epsilon = 0.005): { points: Vec2[]; epsilon: number } {
  if (points.length <= max) return { points, epsilon: 0 };
  for (let eps = epsilon; ; eps *= 1.5) {
    const out = simplifyClosed(points, eps);
    if (out.length <= Math.max(max, 4) || eps > 1e6) return { points: out, epsilon: eps };
  }
}

/** Ramer–Douglas–Peucker on a closed loop. */
export function simplifyClosed(points: Vec2[], epsilon: number): Vec2[] {
  if (points.length <= 4) return points;
  // Split at the point farthest from the first so both halves are open polylines.
  let far = 0, farD = -1;
  for (let i = 1; i < points.length; i++) {
    const d = Math.hypot(points[i][0] - points[0][0], points[i][1] - points[0][1]);
    if (d > farD) {
      farD = d;
      far = i;
    }
  }
  const a = rdp(points.slice(0, far + 1), epsilon);
  const b = rdp([...points.slice(far), points[0]], epsilon);
  return dropCollinear([...a.slice(0, -1), ...b.slice(0, -1)], epsilon);
}

/** RDP keeps its two anchors whatever they are; on a loop the first point can sit mid-edge. */
function dropCollinear(points: Vec2[], epsilon: number): Vec2[] {
  const out = points.slice();
  let changed = true;
  while (changed && out.length > 3) {
    changed = false;
    for (let i = 0; i < out.length && out.length > 3; i++) {
      const [ax, ay] = out[(i + out.length - 1) % out.length];
      const [px, py] = out[i];
      const [bx, by] = out[(i + 1) % out.length];
      const len = Math.hypot(bx - ax, by - ay);
      const d = len === 0 ? Math.hypot(px - ax, py - ay) : Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len;
      if (d <= epsilon) {
        out.splice(i, 1);
        changed = true;
        i--;
      }
    }
  }
  return out;
}

function rdp(points: Vec2[], epsilon: number): Vec2[] {
  if (points.length < 3) return points;
  const [ax, ay] = points[0];
  const [bx, by] = points[points.length - 1];
  const len = Math.hypot(bx - ax, by - ay);
  let idx = 0, maxD = -1;
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i];
    const d = len === 0 ? Math.hypot(px - ax, py - ay) : Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len;
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD <= epsilon) return [points[0], points[points.length - 1]];
  const left = rdp(points.slice(0, idx + 1), epsilon);
  const right = rdp(points.slice(idx), epsilon);
  return [...left.slice(0, -1), ...right];
}

function round(v: number): number {
  return Math.round(v * 1e4) / 1e4;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(a: Vec3): Vec3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
