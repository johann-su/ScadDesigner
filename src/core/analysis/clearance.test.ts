import { test } from "node:test";
import assert from "node:assert/strict";
import { box, combine } from "@/core/mesh/primitives";
import type { Mesh } from "@/core/mesh/mesh";
import { clearanceBetween, splitPieces } from "@/core/analysis/clearance";

const near = (a: number, b: number, tol = 0.01) => Math.abs(a - b) <= tol;

/** A closed surface turned inside out: the wall of a hole. */
function inward(m: Mesh): Mesh {
  const indices = new Uint32Array(m.indices);
  for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  return { positions: m.positions, indices };
}

test("two blocks 0.25 mm apart: that is the closest gap, and the facing sides are a tight spot under 0.3 mm", () => {
  const c = clearanceBetween(box([0, 0, 0], [10, 10, 10]), box([10.25, 0, 0], [20, 10, 10]), { minGap: 0.3 });
  assert.ok(near(c.closest, 0.25), String(c.closest));
  assert.equal(c.overlap, null);
  assert.equal(c.tight.length, 1);
  const t = c.tight[0];
  assert.ok(near(t.gap, 0.25) && near(t.at[0], 10) && near(t.to[0], 10.25));
  // Only the facing side: its extent and area, not the whole of the big triangles beside it.
  assert.ok(near(t.min[0], 9.8, 0.2) && near(t.max[0], 10), JSON.stringify([t.min, t.max]));
  assert.ok(t.area > 90 && t.area < 115, String(t.area));
  // With a looser fit wanted it is still the closest gap, and no spot is too tight.
  assert.equal(clearanceBetween(box([0, 0, 0], [10, 10, 10]), box([10.25, 0, 0], [20, 10, 10]), { minGap: 0.2 }).tight.length, 0);
});

test("overlapping blocks: no gap, and the overlap's extent, depth and volume", () => {
  const c = clearanceBetween(box([0, 0, 0], [10, 10, 10]), box([8, 0, 0], [18, 10, 10]), { minGap: 0.3 });
  assert.equal(c.closest, 0);
  assert.ok(c.overlap);
  assert.ok(c.overlap.volume! > 190 && c.overlap.volume! < 210, String(c.overlap.volume));
  assert.ok(near(c.overlap.min[0], 8, 0.1) && near(c.overlap.max[0], 10, 0.1));
  assert.ok(c.overlap.depth > 0.9 && c.overlap.depth <= 2.001);
});

test("a block in a sealed cavity, 0.3 mm from its walls all round: one tight spot when the fit wants more", () => {
  const housing = combine(box([0, 0, 0], [20, 20, 20]), inward(box([4, 4, 4], [16, 16, 16])));
  const block = box([4.3, 4.3, 4.3], [15.7, 15.7, 15.7]);
  const c = clearanceBetween(block, housing, { minGap: 0.4 });
  assert.ok(near(c.closest, 0.3), String(c.closest));
  assert.equal(c.overlap, null);
  assert.equal(c.tight.length, 1);
  assert.ok(c.tight[0].area > 700, String(c.tight[0].area));
  assert.equal(clearanceBetween(block, housing, { minGap: 0.2 }).tight.length, 0);
});

test("a mesh splits into its pieces, each keeping its original triangles", () => {
  const m = combine(box([0, 0, 0], [5, 5, 5]), box([10, 0, 0], [15, 5, 5]));
  const pieces = splitPieces(m);
  assert.equal(pieces.length, 2);
  assert.deepEqual(pieces.map((p) => p.tris.length), [12, 12]);
  assert.deepEqual([...pieces[1].mesh.indices.slice(0, 3)], [...m.indices.slice(3 * pieces[1].tris[0], 3 * pieces[1].tris[0] + 3)]);
});
