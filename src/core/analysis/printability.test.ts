import { test } from "node:test";
import assert from "node:assert/strict";
import { box, combine } from "@/core/mesh/primitives";
import { transformMesh, type Mesh } from "@/core/mesh/mesh";
import { checkPrintability } from "@/core/analysis/printability";

const kinds = (m: Mesh, settings = {}) => checkPrintability(m, { settings }).issues.map((i) => `${i.severity} ${i.kind}`);

/** Rotation about X by `deg`, column-major. */
function aboutX(deg: number): number[] {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
}

test("a plain plate on the bed prints: no issues", () => {
  const r = checkPrintability(box([0, 0, 0], [40, 20, 6]));
  assert.deepEqual([r.ok, r.issues, r.pieces, r.size], [true, [], 1, [40, 20, 6]]);
});

test("an overhang past 60° from vertical warns, where the slicer would support it; one at 60° prints", () => {
  // Tilted 20° about X, the block's underside is 70° from vertical.
  const r = checkPrintability(transformMesh(box([0, 0, 0], [20, 10, 10]), aboutX(20)));
  const over = r.issues.find((i) => i.kind === "overhang")!;
  assert.equal(over.severity, "warning");
  assert.match(over.message, /up to 70° from vertical/);
  assert.ok(over.area! > 150 && over.tris!.length > 0 && over.at && over.min && over.max);
  assert.equal(r.ok, true);
  assert.ok(!kinds(transformMesh(box([0, 0, 0], [20, 10, 10]), aboutX(30))).includes("warning overhang"));
});

test("a piece above the bed floats; a short flat ceiling bridges and is not reported", () => {
  const r = checkPrintability(combine(box([0, 0, 0], [20, 20, 5]), box([30, 0, 10], [36, 20, 12])));
  assert.equal(r.ok, false);
  assert.deepEqual(r.issues.map((i) => `${i.severity} ${i.kind}`), ["error floating"]);
  assert.match(r.issues[0].message, /starts in mid-air, 10 mm above the bed/);
  assert.deepEqual([r.issues[0].min, r.issues[0].max], [[30, 0, 10], [36, 20, 12]]);
});

test("a wall under half a line is dropped, one under two lines prints as one line, a skin under a layer may not print", () => {
  assert.deepEqual(kinds(box([0, 0, 0], [0.15, 20, 10])), ["error thin-wall"]);
  assert.deepEqual(kinds(box([0, 0, 0], [0.3, 20, 10])), ["warning thin-wall"]);
  assert.match(checkPrintability(box([0, 0, 0], [0.6, 20, 10])).issues[0].message, /0\.6 mm thick, under two 0\.4 mm lines \(0\.8 mm\): it prints as one line/);
  assert.match(checkPrintability(box([0, 0, 0], [20, 20, 0.15])).issues[0].message, /skin 0\.15 mm thick, thinner than one 0\.2 mm layer: it may not print/);
  // A skin of one layer or more, and a wall thick enough for a finer nozzle, are fine.
  assert.deepEqual(kinds(box([0, 0, 0], [20, 20, 0.3])), []);
  assert.deepEqual(kinds(box([0, 0, 0], [0.6, 20, 10]), { nozzle: 0.25, minWall: 0.5 }), []);
});

test("a part bigger than the printer fails; one that fits turned on the bed doesn't", () => {
  assert.deepEqual(kinds(box([0, 0, 0], [250, 100, 10])), ["error too-big"]);
  assert.deepEqual(kinds(box([0, 0, 0], [100, 230, 10]), { buildVolume: [240, 120, 100] }), []);
});

test("an open mesh warns, with where its holes are: slicers close small gaps", () => {
  const m = box([0, 0, 0], [20, 20, 10]);
  const r = checkPrintability({ positions: m.positions, indices: m.indices.slice(3) });
  assert.equal(r.issues[0].kind, "open");
  assert.match(r.issues[0].message, /not closed \(3 open edges, between/);
  assert.ok(r.issues[0].tris!.length > 0 && r.issues[0].min && r.issues[0].max);
  assert.deepEqual([r.issues[0].severity, r.ok], ["warning", true]);
});

/** A box with its triangles turned inside out: the shell of a void. */
function inward(m: Mesh): Mesh {
  const indices = new Uint32Array(m.indices);
  for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  return { positions: m.positions, indices };
}

/** A closed prism: the 2D triangle `tri` (in X/Z) run along Y from 0 to `length`. */
function prism(tri: [number, number][], length: number): Mesh {
  const positions = new Float32Array([...tri.flatMap(([x, z]) => [x, 0, z]), ...tri.flatMap(([x, z]) => [x, length, z])]);
  // Ends and sides, wound to face out for a counter-clockwise triangle seen from -Y.
  const indices = new Uint32Array([0, 1, 2, 3, 5, 4, 0, 3, 4, 0, 4, 1, 1, 4, 5, 1, 5, 2, 2, 5, 3, 2, 3, 0]);
  return { positions, indices };
}

test("a sealed void and a stray sliver are no floating pieces", () => {
  const sliver = box([30, 0, 10], [30.02, 0.01, 10]);
  const r = checkPrintability(combine(box([0, 0, 0], [40, 20, 10]), inward(box([10, 5, 2], [30, 15, 5])), { positions: sliver.positions, indices: sliver.indices }));
  assert.deepEqual([r.ok, r.pieces, r.issues], [true, 1, []]);
});

test("the tip of an acute edge is no thin wall, down to a 15° wedge; a thin tapered fin still is", () => {
  for (const deg of [45, 30, 15]) {
    const wedge = prism([[0, 0], [20, 0], [0, 20 * Math.tan((deg * Math.PI) / 180)]], 10);
    assert.deepEqual(kinds(wedge), [], `${deg}° wedge`);
  }
  // Faces 4° apart: a wall thinning to nothing near its top.
  assert.ok(kinds(prism([[0, 0], [1, 0], [0.55, 14]], 10)).some((k) => k.endsWith("thin-wall")));
});
