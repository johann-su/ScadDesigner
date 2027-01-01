import { test } from "node:test";
import assert from "node:assert/strict";
import { box } from "@/core/mesh/primitives";
import { renderLayers, type Pin } from "@/core/raster/raster";

const RED: [number, number, number] = [0.9, 0.1, 0.1];
const part = box([0, 0, 0], [20, 20, 10]);

/** Pixels within `tol` of a colour. */
function count(rgba: Uint8ClampedArray, c: [number, number, number], tol = 0.04): number {
  return countWhere(rgba, (r, g, b) => Math.abs(r - c[0]) <= tol && Math.abs(g - c[1]) <= tol && Math.abs(b - c[2]) <= tol);
}

function countWhere(rgba: Uint8ClampedArray, keep: (r: number, g: number, b: number) => boolean): number {
  let n = 0;
  for (let i = 0; i < rgba.length; i += 4) if (keep(rgba[i] / 255, rgba[i + 1] / 255, rgba[i + 2] / 255)) n++;
  return n;
}

const draw = (pins: Pin[]) => renderLayers([{ positions: part.positions, indices: part.indices, color: [0.78, 0.79, 0.82] }], { view: "top", width: 200, height: 200, pins }).rgba;

test("a pin on a visible face is drawn in its colour; one under the part is drawn faded", () => {
  assert.equal(count(draw([]), RED), 0);
  const seen = count(draw([{ at: [10, 10, 10], label: "3", color: RED }]), RED);
  assert.ok(seen > 80, `visible pin: ${seen} red pixels`);
  // From the top, the bottom face is behind the top one: the pin is still shown, but never at full strength.
  const hidden = draw([{ at: [10, 10, 0], label: "3", color: RED }]);
  assert.equal(count(hidden, RED), 0);
  assert.ok(countWhere(hidden, (r, g) => r - g > 0.2) > 80, "faded pin drawn");
});

test("a pin's number is written on its disc", () => {
  const one = draw([{ at: [10, 10, 10], label: "1", color: RED }]);
  const eighty = draw([{ at: [10, 10, 10], label: "88", color: RED }]);
  // Light text on a dark-enough red disc: more digits, more white pixels inside it.
  assert.ok(count(eighty, [1, 1, 1], 0.05) > count(one, [1, 1, 1], 0.05));
});

test("tinted triangles take the tint's colour, the rest keep theirs", () => {
  const tris = new Uint8Array(part.indices.length / 3);
  // The top face: the two triangles facing +Z.
  for (let f = 0; f < tris.length; f++) {
    const zs = [0, 1, 2].map((k) => part.positions[3 * part.indices[3 * f + k] + 2]);
    if (zs.every((z) => z === 10)) tris[f] = 1;
  }
  assert.equal(tris.reduce((a, b) => a + b, 0), 2);
  const plain = renderLayers([{ positions: part.positions, indices: part.indices, color: [0.78, 0.79, 0.82] }], { view: "top", width: 100, height: 100 }).rgba;
  const lit = renderLayers([{ positions: part.positions, indices: part.indices, color: [0.78, 0.79, 0.82], tint: { tris, colors: [RED] } }], { view: "top", width: 100, height: 100 }).rgba;
  const reddish = (rgba: Uint8ClampedArray) => countWhere(rgba, (r, g, b) => r - g > 0.3 && r - b > 0.3);
  assert.equal(reddish(plain), 0);
  assert.ok(reddish(lit) > 5000, `${reddish(lit)} reddish pixels`);
  // From below, the top face is out of sight: nothing of the tint shows.
  assert.equal(reddish(renderLayers([{ positions: part.positions, indices: part.indices, color: [0.78, 0.79, 0.82], tint: { tris, colors: [RED] } }], { view: "bottom", width: 100, height: 100 }).rgba), 0);
});

test("a line along a visible edge is drawn in its colour; one behind the part only faded", () => {
  const layer = [{ positions: part.positions, indices: part.indices, color: [0.78, 0.79, 0.82] as [number, number, number] }];
  const onTop = renderLayers(layer, { view: "iso", width: 200, height: 200, lines: [{ points: [[0, 0, 10], [20, 0, 10]], color: RED }] }).rgba;
  assert.ok(count(onTop, RED) > 40, `${count(onTop, RED)} red pixels`);
  // Most of the back bottom edge, seen from the front above, is behind the part (its far end is on the outline, so it stops short).
  const behind = renderLayers(layer, { view: "iso", width: 200, height: 200, lines: [{ points: [[2, 20, 0], [12, 20, 0]], color: RED }] }).rgba;
  assert.equal(count(behind, RED), 0);
  assert.ok(countWhere(behind, (r, g) => r - g > 0.15) > 20, "faded line drawn");
});
