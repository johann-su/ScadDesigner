// End-to-end through the real OpenSCAD binary: the colour-tag contract only holds if OpenSCAD keeps behaving the way instrument.ts assumes. Skipped when no openscad is on the PATH (set OPENSCAD_BIN to point at one).

import { test } from "node:test";
import assert from "node:assert/strict";
import { NativeEngine } from "@/node/native-engine";
import { customizerParams, renderProject } from "@/engine/pipeline";
import { volume } from "@/core/mesh/mesh";

const engine = new NativeEngine({ timeoutMs: 60_000 });
const available = await engine.available();
const skip = available ? false : "openscad not found (set OPENSCAD_BIN)";

const bracket = `// [Size]
width = 40; // [10:100]

module hole(at) translate([at, 10, -1]) cylinder(d = 6, h = 7, $fn = 32);

color("red") difference() {
  cube([width, 20, 5]);
  hole(10);
  hole(width - 10);
}
translate([0, 0, 5]) linear_extrude(15) square([5, 20]);
`;

test("every triangle of a render comes back tagged with the call that made it", { skip }, async () => {
  const out = await renderProject(engine, { files: { "main.scad": bracket }, main: "main.scad" });
  assert.equal(out.ok, true, out.log);
  assert.equal(out.traceNote, undefined);
  const mesh = out.mesh!;
  const names = new Map<string, number>();
  for (const tag of out.triTags!) {
    assert.ok(tag > 0, "untraced triangle");
    const name = out.tags[tag - 1].name;
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  assert.deepEqual([...names.keys()].sort(), ["cube", "cylinder", "linear_extrude"]);
  // Hole walls are made by the cylinder that was subtracted: a cut face carries the cutter's tag. 2 holes x 32 facets x 2 triangles.
  assert.equal(names.get("cylinder"), 128);
  // Tagging must not change the geometry: 40x20x5 plate minus two d6 holes, plus the 5x20x15 wall.
  const holes = 2 * 5 * (32 / 2) * 9 * Math.sin((2 * Math.PI) / 32);
  assert.ok(Math.abs(volume(mesh) - (40 * 20 * 5 - holes + 5 * 20 * 15)) < 0.01);
});

test("the cursor on a module call highlights exactly the triangles that module made", { skip }, async () => {
  const out = await renderProject(engine, { files: { "main.scad": bracket }, main: "main.scad" });
  const tags = out.trace!.tagsAt("main.scad", bracket.indexOf("hole(10)"));
  assert.deepEqual(tags.map((t) => out.tags[t - 1].name), ["cylinder"]);
});

test("customizer values reach the render, and diagnostics keep the user's line numbers", { skip }, async () => {
  const out = await renderProject(
    engine,
    { files: { "main.scad": `${bracket}cube(undefined_size);\n` }, main: "main.scad" },
    { parameters: { width: 60 } },
  );
  assert.equal(out.ok, true);
  const warning = out.diagnostics.find((d) => d.severity === "warning");
  assert.equal(warning?.line, 12);
  assert.equal(warning?.file, "main.scad");
  // The plate is 60 wide now.
  let maxX = -Infinity;
  for (let i = 0; i < out.mesh!.positions.length; i += 3) maxX = Math.max(maxX, out.mesh!.positions[i]);
  assert.equal(maxX, 60);
});

test("a syntax error is reported on its line and nothing is rendered", { skip }, async () => {
  const src = "cube(1);\ntranslate([1, 0, 0] cube(2);\nsphere(3);\n";
  const out = await renderProject(engine, { files: { "main.scad": src }, main: "main.scad" });
  assert.equal(out.ok, false);
  const error = out.diagnostics.find((d) => d.severity === "error" && d.line !== undefined);
  assert.equal(error?.line, 2);
  assert.equal(error?.file, "main.scad");
});

test("customizer parameters come from OpenSCAD's own parameter export", { skip }, async () => {
  const params = await customizerParams(engine, { files: { "main.scad": bracket }, main: "main.scad" });
  assert.deepEqual(
    params.map((p) => [p.name, p.type, p.initial, p.min, p.max]),
    [["width", "number", 40, 10, 100]],
  );
});
