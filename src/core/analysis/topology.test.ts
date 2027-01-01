import { test } from "node:test";
import assert from "node:assert/strict";
import { box, combine, cylinder } from "@/core/mesh/primitives";
import { weld, type Mesh } from "@/core/mesh/mesh";
import { meshAdjacency } from "@/core/analysis/feature";
import { describeCorner, describeEdge, meshTopology, nearestCorner, nearestEdge } from "@/core/analysis/topology";

const topo = (m: Mesh) => meshTopology(m, meshAdjacency(m));

test("a box has six faces, twelve straight edges and eight corners of three faces", () => {
  const m = box([0, 0, 0], [40, 30, 10]);
  const t = topo(m);
  assert.deepEqual([t.faces.length, t.edges.length, t.corners.length, t.crisp], [6, 12, 8, true]);
  const shapes = t.edges.map((_, i) => describeEdge(m, t, i));
  assert.ok(shapes.every((e) => e.kind === "line"));
  assert.deepEqual(shapes.map((e) => e.length).sort((a, b) => a - b), [10, 10, 10, 10, 30, 30, 30, 30, 40, 40, 40, 40]);
  assert.ok(t.corners.every((c) => c.faces.length === 3));
  // Every edge has a face on each side, and a triangle of each to read its code from.
  assert.ok(t.edges.every((e) => e.faces[0] !== e.faces[1] && e.faces[1] >= 0 && e.sideTris.every((f) => t.faceOf[f] === e.faces[e.sideTris.indexOf(f)])));
});

test("a faceted cylinder's seams are no edges: its rims are two round edges with their diameter", () => {
  const m = cylinder([10, 15], 3.25, -1, 11, 64);
  const t = topo(m);
  assert.deepEqual([t.faces.length, t.edges.length, t.corners.length], [3, 2, 0]);
  const rims = t.edges.map((_, i) => describeEdge(m, t, i)).sort((a, b) => a.center![2] - b.center![2]);
  assert.ok(rims.every((e) => e.kind === "circle" && Math.abs(e.diameter! - 6.5) < 1e-3));
  assert.deepEqual(rims.map((e) => e.summary), ["round edge Ø6.5, axis Z at (10, 15), z = -1", "round edge Ø6.5, axis Z at (10, 15), z = 11"]);
});

test("where faces meet is decided by CREASE_DEG: 10 sides (36°) are faceted, 11 sides (32.7°) are round", () => {
  const ten = topo(cylinder([0, 0], 5, 0, 4, 10));
  assert.deepEqual([ten.faces.length, ten.edges.length, ten.corners.length], [12, 30, 20]);
  const eleven = topo(cylinder([0, 0], 5, 0, 4, 11));
  assert.deepEqual([eleven.faces.length, eleven.edges.length, eleven.corners.length], [3, 2, 0]);
});

test("an open mesh's rim is an edge with one open side", () => {
  const quad: Mesh = { positions: Float32Array.from([0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0]), indices: Uint32Array.from([0, 1, 2, 0, 2, 3]) };
  const t = topo(quad);
  assert.equal(t.edges.length, 1);
  assert.deepEqual([t.edges[0].faces[1], t.edges[0].sideTris[1], t.edges[0].closed], [-1, -1, true]);
  const e = describeEdge(quad, t, 0);
  assert.equal(e.rim, true);
  assert.match(e.summary, /^open rim, /);
});

test("the nearest edge and corner to a point, and how they read", () => {
  const m = box([0, 0, 0], [40, 30, 10]);
  const t = topo(m);
  const near = nearestEdge(m, t, [20, -0.3, 10.2])!;
  assert.deepEqual(near.point, [20, 0, 10]);
  assert.match(describeEdge(m, t, near.edge).summary, /^straight edge, 40 mm along X, from \((0|40), 0, 10\) to \((40|0), 0, 10\)$/);
  const corner = nearestCorner(m, t, [39, 29, 11])!;
  assert.deepEqual(describeCorner(m, t, corner.corner), { point: [40, 30, 10], summary: "corner of 3 faces at (40, 30, 10)" });
});

/** A UV sphere of radius 10, each vertex pushed in or out at random by up to `noise`. */
function sphere(noise: number, center: [number, number, number] = [0, 0, 0], seg = 64, rings = 32): Mesh {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  const pos: number[] = [];
  for (let j = 0; j <= rings; j++) for (let i = 0; i < seg; i++) {
    const th = (Math.PI * j) / rings, ph = (2 * Math.PI * i) / seg;
    const r = 10 + (j === 0 || j === rings ? 0 : rand() * noise);
    pos.push(center[0] + r * Math.sin(th) * Math.cos(ph), center[1] + r * Math.sin(th) * Math.sin(ph), center[2] + r * Math.cos(th));
  }
  const idx: number[] = [];
  for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) {
    const a = j * seg + i, b = j * seg + ((i + 1) % seg), c = (j + 1) * seg + i, d = (j + 1) * seg + ((i + 1) % seg);
    idx.push(a, c, b, b, c, d);
  }
  return weld(Float32Array.from(pos), Uint32Array.from(idx));
}

test("a noisy surface (a scan) is not crisp: its creases are noise, not edges", () => {
  const m = sphere(0.8);
  const t = topo(m);
  assert.equal(t.crisp, false, `${t.faces.length} faces from ${m.indices.length / 3} triangles`);
});

test("a part rounded all over is crisp: its tessellation still has exactly coplanar neighbours", () => {
  // Many faces that are neither plane nor cylinder, as on a filleted or lofted part.
  const balls: Mesh[] = [];
  for (let i = 0; i < 24; i++) balls.push(sphere(0, [30 * (i % 6), 30 * Math.floor(i / 6), 0], 32, 16));
  const t = topo(combine(...balls));
  assert.equal(t.faces.length, 24);
  assert.equal(t.crisp, true);
});
