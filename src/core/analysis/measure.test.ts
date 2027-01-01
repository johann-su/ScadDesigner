import { test } from "node:test";
import assert from "node:assert/strict";
import { box, combine, cylinder } from "@/core/mesh/primitives";
import { SurfaceQuery } from "@/core/analysis/surface";
import { wallAt } from "@/core/analysis/measure";

const near = (a: number | null, b: number, tol = 1e-3) => a !== null && Math.abs(a - b) <= tol;

test("thickness is the material behind a face, across the empty space in front of it to the next part", () => {
  // Two blocks 5 mm apart: from the first block's +X face, 10 mm of material behind and a 5 mm gap in front.
  const q = new SurfaceQuery(combine(box([0, 0, 0], [10, 10, 6]), box([15, 0, 0], [25, 10, 6])));
  const r = wallAt(q, [10, 5, 3], [1, 0, 0]);
  assert.ok(near(r.thickness, 10), `thickness ${r.thickness}`);
  assert.ok(near(r.across, 5), `across ${r.across}`);
  assert.deepEqual(r.thicknessTo, [0, 5, 3]);
  assert.deepEqual(r.acrossTo, [15, 5, 3]);
});

test("a face with nothing in front has no across; an unnormalised normal reads the same", () => {
  const q = new SurfaceQuery(box([0, 0, 0], [40, 20, 6]));
  const r = wallAt(q, [20, 10, 6], [0, 0, 3]);
  assert.ok(near(r.thickness, 6));
  assert.equal(r.across, null);
  assert.equal(r.acrossTo, undefined);
});

test("across a round boss's side face reaches the next one, and thickness is the boss's diameter through its axis", () => {
  // Two Ø8 pins 20 mm apart on centre: from the first pin's +X side, 8 mm through it and 12 mm to the second.
  const q = new SurfaceQuery(combine(cylinder([0, 0], 4, 0, 10, 96), cylinder([20, 0], 4, 0, 10, 96)));
  const r = wallAt(q, [4, 0, 5], [1, 0, 0]);
  assert.ok(near(r.thickness, 8, 0.01), `thickness ${r.thickness}`);
  assert.ok(near(r.across, 12, 0.01), `across ${r.across}`);
});
