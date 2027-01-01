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
