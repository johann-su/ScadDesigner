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

test("a plain plate on the bed prints: no issues, all its base on the bed", () => {
  const r = checkPrintability(box([0, 0, 0], [40, 20, 6]));
  assert.deepEqual([r.ok, r.issues, r.pieces, r.contactArea, r.size], [true, [], 1, 800, [40, 20, 6]]);
});

test("a block tilted 30° overhangs at 60° from vertical and rests on an edge", () => {
  const r = checkPrintability(transformMesh(box([0, 0, 0], [20, 10, 10]), aboutX(30)));
  const over = r.issues.find((i) => i.kind === "overhang")!;
  assert.equal(over.severity, "warning");
  assert.match(over.message, /up to 60° from vertical/);
  assert.ok(over.area! > 150 && over.tris!.length > 0 && over.at && over.min && over.max);
  assert.match(r.issues.find((i) => i.kind === "small-contact")!.message, /rests on an edge or a point/);
  assert.equal(r.ok, true);
});

test("a piece above the bed floats; a short flat ceiling is a bridge", () => {
  const r = checkPrintability(combine(box([0, 0, 0], [20, 20, 5]), box([30, 0, 10], [36, 20, 12])));
  assert.equal(r.ok, false);
  const floating = r.issues.find((i) => i.kind === "floating" && i.severity === "error")!;
  assert.match(floating.message, /starts in mid-air, 10 mm above the bed/);
  assert.deepEqual([floating.min, floating.max], [[30, 0, 10], [36, 20, 12]]);
  assert.match(r.issues.find((i) => i.kind === "bridge")!.message, /flat ceiling 6 mm across, 10 mm up/);
  assert.ok(r.issues.some((i) => i.kind === "floating" && i.severity === "info" && /2 separate pieces/.test(i.message)));
});

test("walls under two lines warn, under one line fail, once per wall; skins are judged in layers", () => {
  // A fin standing on its edge: one thin wall (both its faces), and little of it on the bed.
  assert.deepEqual(kinds(box([0, 0, 0], [0.6, 20, 10])), ["warning thin-wall", "warning small-contact"]);
  assert.deepEqual(kinds(box([0, 0, 0], [0.3, 20, 10])), ["error thin-wall", "warning small-contact"]);
  const skin = checkPrintability(box([0, 0, 0], [20, 20, 0.15]));
  assert.match(skin.issues[0].message, /0\.15 mm thick \(0\.8 layers of 0\.2 mm\): thinner than one layer/);
  // Thick enough with a finer nozzle and layers.
  assert.deepEqual(kinds(box([0, 0, 0], [0.6, 20, 10]), { nozzle: 0.25, minWall: 0.5 }), ["warning small-contact"]);
});

test("a part bigger than the printer fails; one that fits turned on the bed doesn't", () => {
  assert.deepEqual(kinds(box([0, 0, 0], [250, 100, 10])), ["error too-big"]);
  assert.deepEqual(kinds(box([0, 0, 0], [100, 230, 10]), { buildVolume: [240, 120, 100] }), []);
});

test("an open mesh fails", () => {
  const m = box([0, 0, 0], [20, 20, 10]);
  const r = checkPrintability({ positions: m.positions, indices: m.indices.slice(3) });
  assert.equal(r.issues[0].kind, "open");
  assert.match(r.issues[0].message, /not closed \(3 open edges, between/);
  assert.ok(r.issues[0].tris!.length > 0 && r.issues[0].min && r.issues[0].max);
  assert.equal(r.ok, false);
});

test("a 45° face is at the limit and prints", () => {
  // A block standing on an edge-down 45° is too little contact, but its 45° faces are no overhang.
  const r = checkPrintability(transformMesh(box([0, 0, 0], [20, 10, 10]), aboutX(45)));
  assert.ok(!r.issues.some((i) => i.kind === "overhang"), r.issues.map((i) => i.message).join("\n"));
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

test("a sealed void inside the part is a cavity, not a floating piece", () => {
  const r = checkPrintability(combine(box([0, 0, 0], [40, 20, 10]), inward(box([10, 5, 2], [30, 15, 5]))));
  assert.deepEqual([r.ok, r.pieces], [true, 1]);
  const cavity = r.issues.find((i) => i.kind === "cavity")!;
  assert.match(cavity.message, /sealed cavity inside the part \(20 × 10 × 3 mm\)/);
  assert.ok(!r.issues.some((i) => i.kind === "floating"));
});

test("the tip of an acute edge is no thin wall; a thin fin still is", () => {
  // A 45° wedge lying on the bed: every ray near its tip is short, but its far side leans away.
  const wedge = prism([[0, 0], [20, 0], [0, 20]], 10);
  assert.ok(!checkPrintability(wedge).issues.some((i) => i.kind === "thin-wall"), checkPrintability(wedge).issues.map((i) => i.message).join("\n"));
  // A tapered fin (faces 2° apart) is a thin wall near its top.
  const fin = prism([[0, 0], [1, 0], [0.55, 14]], 10);
  assert.ok(checkPrintability(fin).issues.some((i) => i.kind === "thin-wall"));
});

test("a stray sliver with no volume is noted, not a floating piece", () => {
  const flat = box([30, 0, 10], [30.02, 0.01, 10]);
  const r = checkPrintability(combine(box([0, 0, 0], [20, 20, 5]), { positions: flat.positions, indices: flat.indices }));
  assert.deepEqual([r.ok, r.pieces], [true, 1]);
  assert.match(r.issues.find((i) => i.kind === "floating")!.message, /stray sliver of geometry \(0\.02 mm, no volume\) at z = 10/);
});
