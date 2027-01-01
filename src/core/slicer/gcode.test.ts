import { test } from "node:test";
import assert from "node:assert/strict";
import { parseGcode } from "@/core/slicer/gcode";
import { compareSlice } from "@/core/slicer/compare";
import { box } from "@/core/mesh/primitives";

test("G-code reads back as extrusions with their feature, layer and width; travel, z-hops and retractions are not extrusions", () => {
  const g = `G90\nM83\n;LAYER_CHANGE\n;Z:0.2\n;HEIGHT:0.2\n;TYPE:Outer wall\n;WIDTH:0.45\nG1 X10 Y10 F3000\nG1 X20 Y10 E0.5\nG1 E-0.8\nG1 Z0.6\nG1 X20 Y20\nG1 Z0.2\nG1 E0.8\n;TYPE:Bridge\nG1 X10 Y20 E0.4\n;Z:0.4\nG1 X10 Y10 E0.3\n`;
  const p = parseGcode(g);
  assert.deepEqual(p.layers, [0.2, 0.4]);
  assert.deepEqual(p.extrusions.map((e) => [e.type, e.z, e.x0, e.y0, e.x1, e.y1]), [["Outer wall", 0.2, 10, 10, 20, 10], ["Bridge", 0.2, 20, 20, 10, 20], ["Bridge", 0.4, 10, 20, 10, 10]]);
  assert.equal(p.extrusions[0].width, 0.45);
  assert.deepEqual(Object.keys(p.byType), ["Outer wall", "Bridge"]);
});

test("absolute extrusion counts the difference, and G92 resets it", () => {
  const p = parseGcode(`M82\n;Z:0.2\nG1 X0 Y0\nG1 X5 Y0 E1\nG1 X5 Y5 E1.5\nG92 E0\nG1 X0 Y5 E0.2\n`);
  assert.deepEqual(p.extrusions.map((e) => Math.round(e.e * 10) / 10), [1, 0.5, 0.2]);
});

test("a surface printed nowhere near is dropped, and extrusions outside the model are added", () => {
  // A 10 mm cube printed as its outline at each layer, shifted by the offset, with one stray line 5 mm outside it.
  const lines: string[] = ["M83"];
  for (let z = 0.2; z <= 10.001; z += 0.2) {
    lines.push(`;Z:${z.toFixed(1)}`, ";HEIGHT:0.2", ";TYPE:Outer wall", "G1 X100.2 Y100.2", "G1 X109.8 Y100.2 E1", "G1 X109.8 Y109.8 E1", "G1 X100.2 Y109.8 E1", "G1 X100.2 Y100.2 E1");
  }
  lines.push(";TYPE:Sparse infill", "G1 X115 Y100", "G1 X115 Y110 E1");
  const c = compareSlice(box([0, 0, 0], [10, 10, 10]), parseGcode(lines.join("\n")), { offset: [100, 100, 0], samples: 3000 });
  // The walls are printed; the middle of the top and bottom faces (no infill) are not.
  assert.ok(c.coveredPct > 40 && c.coveredPct < 80, String(c.coveredPct));
  assert.ok(c.dropped.some((r) => r.min[2] > 9.9) && c.dropped.some((r) => r.max[2] < 0.1));
  assert.equal(c.added.length, 1);
  assert.ok(c.added[0].min[0] > 14 && c.added[0].max[0] < 16);
  assert.ok(c.features["Outer wall"].e > 100);
});
