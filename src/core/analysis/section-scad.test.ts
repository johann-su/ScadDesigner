import { test } from "node:test";
import assert from "node:assert/strict";
import { box, combine, cylinder } from "@/core/mesh/primitives";
import { axisPlane, sectionMesh } from "@/core/analysis/section";
import { loopToScad, sectionToScad } from "@/core/analysis/section-scad";
import type { Mesh } from "@/core/mesh/mesh";

function flipped(m: Mesh): Mesh {
  const indices = new Uint32Array(m.indices);
  for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  return { positions: m.positions, indices };
}

test("a plate with a hole reads back as the OpenSCAD that would make it", () => {
  // The point of the snippet: paste it into linear_extrude() and get the cut back.
  const part = combine(box([0, 0, 0], [40, 20, 4]), flipped(cylinder([30, 10], 4, -1, 5, 128)));
  const scad = sectionToScad(sectionMesh(part, axisPlane("z", 2)));
  const m = /^difference\(\) \{\n {2}square\(\[40, 20\]\);\n {2}translate\(\[30, 10\]\) circle\(d = ([\d.]+)\);\n\}$/.exec(scad);
  assert.ok(m, scad);
  // A 128-gon inscribed in r = 4: the fitted diameter lands just under 8.
  assert.ok(Math.abs(Number(m[1]) - 8) < 0.005);
});

test("loops are written as circle, square or polygon with readable numbers", () => {
  assert.equal(loopToScad({ kind: "circle", center: [0, 0], r: 2.5, residual: 0 }), "circle(d = 5);");
  assert.equal(loopToScad({ kind: "rectangle", min: [-5, 2], max: [5, 4.5] }), "translate([-5, 2]) square([10, 2.5]);");
  assert.equal(loopToScad({ kind: "polygon", points: [[0, 0], [3, 0], [0, 4.0001]] }), "polygon([[0, 0], [3, 0], [0, 4]]);");
});

test("several separate outlines are unioned", () => {
  const two = combine(box([0, 0, 0], [5, 5, 5]), box([10, 0, 0], [15, 5, 5]));
  assert.match(sectionToScad(sectionMesh(two, axisPlane("z", 1))), /^union\(\) \{\n {4}square\(\[5, 5\]\);\n {4}translate\(\[10, 0\]\) square\(\[5, 5\]\);\n {2}\}$/);
});
