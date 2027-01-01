import { test } from "node:test";
import assert from "node:assert/strict";
import { box, combine, cylinder } from "@/core/mesh/primitives";
import { weld, type Mesh } from "@/core/mesh/mesh";
import { connectedPieces, faceAt, growFace, meshAdjacency } from "@/core/analysis/feature";

const near = (a: number, b: number, tol = 1e-3) => Math.abs(a - b) <= tol;

/** The first triangle whose centroid is within `tol` of `p`. */
function triNear(m: Mesh, p: [number, number, number], tol = 2): number {
  let best = -1, bestD = Infinity;
  for (let f = 0; f < m.indices.length / 3; f++) {
    const c = [0, 1, 2].map((d) => [0, 1, 2].reduce((s, k) => s + m.positions[3 * m.indices[3 * f + k] + d], 0) / 3);
    const dist = Math.hypot(c[0] - p[0], c[1] - p[1], c[2] - p[2]);
    if (dist < bestD) [best, bestD] = [f, dist];
  }
  assert.ok(bestD <= tol, `no triangle near ${p}`);
  return best;
}

/** The inside of a tube: a cylinder wall turned inside out, as the wall of a drilled hole is. */
function flipped(m: Mesh): Mesh {
  const idx = Uint32Array.from(m.indices);
  for (let f = 0; f < idx.length / 3; f++) [idx[3 * f + 1], idx[3 * f + 2]] = [idx[3 * f + 2], idx[3 * f + 1]];
  return { positions: m.positions, indices: idx };
}

/** A round over an edge: a quarter of a cylinder wall along X, radius 2, in 16 facets. */
function quarterRound(): Mesh {
  const pos: number[] = [];
  const idx: number[] = [];
  const n = 16;
  for (const x of [0, 10]) for (let i = 0; i <= n; i++) {
    const a = ((Math.PI / 2) * i) / n;
    pos.push(x, 2 * Math.cos(a), 2 * Math.sin(a));
  }
  for (let i = 0; i < n; i++) idx.push(i, i + 1, n + 1 + i + 1, i, n + 1 + i + 1, n + 1 + i);
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}

/** A sphere with no creases at all: nothing stops a face growing over it. */
function uvSphere(r: number, seg = 24, rings = 12): Mesh {
  const pos: number[] = [];
  for (let j = 0; j <= rings; j++) for (let i = 0; i < seg; i++) {
    const th = (Math.PI * j) / rings, ph = (2 * Math.PI * i) / seg;
    pos.push(r * Math.sin(th) * Math.cos(ph), r * Math.sin(th) * Math.sin(ph), r * Math.cos(th));
  }
  const idx: number[] = [];
  for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) {
    const a = j * seg + i, b = j * seg + ((i + 1) % seg), c = (j + 1) * seg + i, d = (j + 1) * seg + ((i + 1) % seg);
    idx.push(a, c, b, b, c, d);
  }
  return weld(Float32Array.from(pos), Uint32Array.from(idx));
}

test("a flat face stops at the creases around it and reads as a plane with its size", () => {
  const m = box([0, 0, 0], [40, 30, 10]);
  const adj = meshAdjacency(m);
  const top = triNear(m, [20, 15, 10], 15);
  assert.equal(growFace(adj, top).length, 2);
  const fit = faceAt(m, adj, top);
  assert.equal(fit.kind, "plane");
  if (fit.kind !== "plane") return;
  assert.deepEqual(fit.normal, [0, 0, 1]);
  assert.equal(fit.offset, 10);
  assert.equal(fit.area, 1200);
  assert.equal(fit.summary, "flat face facing +Z at z = 10, 40 × 30 mm");
  const bottom = faceAt(m, adj, triNear(m, [20, 15, 0], 15));
  assert.equal(bottom.summary, "flat face facing -Z at z = 0, 40 × 30 mm");
});

test("a faceted cylinder wall is one face (not its caps), read as a boss outside and a hole inside", () => {
  const boss = cylinder([20, 24], 2.5, 10, 14, 48);
  const adj = meshAdjacency(boss);
  const wallTri = triNear(boss, [22.5, 24, 12]);
  assert.equal(growFace(adj, wallTri).length, 96);
  const fit = faceAt(boss, adj, wallTri);
  assert.equal(fit.kind, "cylinder");
  if (fit.kind !== "cylinder") return;
  assert.equal(fit.role, "boss");
  assert.deepEqual(fit.axis, [0, 0, 1]);
  assert.ok(near(fit.diameter, 5) && near(fit.length, 4), JSON.stringify(fit));
  assert.deepEqual(fit.center, [20, 24, 12]);
  assert.equal(fit.sweepDeg, 360);
  assert.equal(fit.summary, "round boss Ø5 × 4, axis Z at (20, 24)");

  const bore = flipped(cylinder([10, 15], 3.25, -1, 11, 64));
  const hole = faceAt(bore, meshAdjacency(bore), triNear(bore, [13.25, 15, 3]));
  assert.equal(hole.kind === "cylinder" && hole.role, "hole");
  assert.equal(hole.summary, "hole Ø6.5 × 12, axis Z at (10, 15)");
});

test("a round over an edge is a partial cylinder: its radius and how far round it goes", () => {
  const m = quarterRound();
  const fit = faceAt(m, meshAdjacency(m), triNear(m, [5, 1.4, 1.4]));
  assert.equal(fit.kind, "cylinder");
  if (fit.kind !== "cylinder") return;
  assert.deepEqual(fit.axis, [1, 0, 0]);
  assert.ok(near(fit.diameter, 4) && near(fit.length, 10));
  assert.ok(Math.abs(fit.sweepDeg - 90) <= 1, `sweep ${fit.sweepDeg}`);
  assert.equal(fit.summary, "rounded edge R2 over 90°, 10 long, axis X at (0, 0)");
});

test("a growing face can be kept to some triangles, and separate shells are separate pieces", () => {
  const m = combine(box([0, 0, 0], [4, 4, 4]), box([10, 0, 0], [14, 4, 4]));
  const adj = meshAdjacency(m);
  const all = Array.from({ length: m.indices.length / 3 }, (_, f) => f);
  assert.deepEqual(connectedPieces(adj, all).map((p) => p.length), [12, 12]);
  const top = triNear(m, [2, 2, 4], 2);
  assert.deepEqual(growFace(adj, top, { within: (f) => f === top }), [top]);
});

test("a surface with no creases is no distinct face, not a shape", () => {
  const m = uvSphere(10);
  const adj = meshAdjacency(m);
  const fit = faceAt(m, adj, 0);
  assert.equal(fit.kind, "freeform");
  assert.equal(fit.kind === "freeform" && fit.distinct, false);
  assert.equal(fit.summary, "no distinct face here (rounded or scanned surface)");
});
