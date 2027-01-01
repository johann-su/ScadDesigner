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

test("cut at a plane, a solid shows its cut face hatched where its outside was, and nothing on the cut-away side is drawn", () => {
  const cube = box([0, 0, 0], [20, 20, 20]);
  const layer = [{ positions: cube.positions, indices: cube.indices, color: [0.2, 0.4, 0.9] as [number, number, number] }];
  const spec = { view: "right" as const, width: 120, height: 120 };
  const whole = renderLayers(layer, spec).rgba;
  const cut = renderLayers(layer, { ...spec, clip: { normal: [1, 0, 0], offset: 10 }, pins: [{ at: [20, 10, 10], label: "1", color: RED }] }).rgba;
  const px = (rgba: Uint8ClampedArray, x: number, y: number) => [0, 1, 2].map((k) => rgba[4 * (y * 120 + x) + k]);
  // The middle of the picture: lit face before, flat hatched cut face after, two shades of it in stripes.
  assert.notDeepEqual(px(whole, 60, 60), px(cut, 60, 60));
  const shades = new Set<string>();
  for (let x = 40; x < 80; x++) shades.add(px(cut, x, 60).join(","));
  assert.ok(shades.size >= 2, `${shades.size} shades`);
  // The pin on the face that was cut away is gone with it.
  assert.equal(count(cut, RED), 0);
});

test("a part behind the cut plane is drawn as it is, and one across it is cut", () => {
  const near = box([0, 0, 0], [10, 10, 10]);
  const behind = box([0, 0, 30], [10, 10, 40]);
  const layers = [
    { positions: near.positions, indices: near.indices, color: [0.9, 0.2, 0.2] as [number, number, number] },
    { positions: behind.positions, indices: behind.indices, color: [0.2, 0.8, 0.2] as [number, number, number] },
  ];
  // Cut away everything above z = 20: the upper block disappears, the lower one is whole.
  const img = renderLayers(layers, { view: "iso", width: 160, height: 160, clip: { normal: [0, 0, 1], offset: 20 }, fit: { min: [0, 0, 0], max: [10, 10, 40] } }).rgba;
  assert.equal(countWhere(img, (r, g, b) => g > 0.4 && r < 0.3 && b < 0.3), 0);
  assert.ok(countWhere(img, (r, g, b) => r > 0.4 && g < 0.3 && b < 0.3) > 200);
});

test("two overlapping parts cut open: each shows its own cut face, whatever of the other lies inside it, and where their sections overlap is red", () => {
  const a = box([0, 0, 0], [12, 10, 10]);
  const b = box([8, 0, 0], [20, 10, 10]);
  const layers = [
    { positions: a.positions, indices: a.indices, color: [0.2, 0.3, 0.9] as [number, number, number] },
    { positions: b.positions, indices: b.indices, color: [0.9, 0.8, 0.2] as [number, number, number] },
  ];
  // Cut away y > 5 and look straight at the cut: x runs across the picture.
  const section = (x0: number, x1: number): [number, number, number][] => [[x0, 5, 0], [x1, 5, 0], [x1, 5, 10], [x0, 5, 10]];
  const spec = { view: "back" as const, width: 200, height: 100, fit: { min: [0, 0, 0] as [number, number, number], max: [20, 10, 10] as [number, number, number] }, margin: 0 };
  const plain = renderLayers(layers, { ...spec, clip: { normal: [0, 1, 0], offset: 5 } }).rgba;
  const marked = renderLayers(layers, { ...spec, clip: { normal: [0, 1, 0], offset: 5, overlaps: [[section(0, 12)], [section(8, 20)]] } }).rgba;
  // Seen from the back, x = 0 is on the right. The yellow part's cut face, well inside it and outside the overlap (x = 16), is yellow-ish, not the blue part's inside face.
  const px = (rgba: Uint8ClampedArray, x: number) => [0, 1, 2].map((k) => rgba[4 * (50 * 200 + Math.round(200 - x * 10)) + k] / 255);
  const [r, g, bl] = px(plain, 16);
  assert.ok(r > bl && g > bl, `x = 16 is ${[r, g, bl]}`);
  const [r2, g2, b2] = px(plain, 4);
  assert.ok(b2 > r2, `x = 4 is ${[r2, g2, b2]}`);
  // The overlap (x 8 to 12) is red only when the sections are given.
  const redAt = (rgba: Uint8ClampedArray, x: number) => ((c) => c[0] > 0.4 && c[1] < 0.25 && c[2] < 0.25)(px(rgba, x));
  assert.ok(!redAt(plain, 10));
  assert.ok(redAt(marked, 10) || redAt(marked, 10.3), "overlap red");
  assert.ok(!redAt(marked, 4) && !redAt(marked, 16));
});
