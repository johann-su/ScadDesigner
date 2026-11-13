import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyCall, instrument, tagColorExpr, tagFromRgb } from "@/core/scad/instrument";
import { TraceIndex } from "@/core/scad/trace";

const main = `module post(h) {
  cylinder(d = 4, h = h);
}
color("red") difference() {
  cube([20, 10, 5]);
  translate([5, 5, -1]) post(7);
}
linear_extrude(3)
  circle(2);
hull() { cube(1); sphere(2); }
translate([30, 0, 0]) cuboid(5);
`;

test("tags geometry-producing calls, never transforms, booleans or the project's own modules", () => {
  const r = instrument({ "main.scad": main });
  assert.deepEqual(
    r.tags.map((t) => [t.tag, t.name, t.kind, t.line]),
    [
      [1, "cube", "primitive", 5],
      [2, "linear_extrude", "generator", 8],
      [3, "hull", "generator", 10],
      [4, "cuboid", "library", 11],
      [5, "cylinder", "primitive", 2],
    ],
  );
});

test("children of a generator are left untagged: OpenSCAD drops their colour anyway", () => {
  const r = instrument({ "main.scad": main });
  assert.ok(!r.tags.some((t) => t.name === "circle" || t.name === "sphere" || (t.name === "cube" && t.line === 10)));
  assert.match(r.files["main.scad"], /color\(\[[^\]]+\]\) hull\(\) \{ cube\(1\); sphere\(2\); \}/);
});

test("the user's own color() is neutralised, because an outer colour would override the tags", () => {
  const r = instrument({ "main.scad": main });
  assert.match(r.files["main.scad"], /^union\( {5}\) difference\(\)/m);
  assert.doesNotMatch(r.files["main.scad"], /color\("red"\)/);
});

test("the rewrite keeps every line where it was, so OpenSCAD's line numbers still point at the user's code", () => {
  const src = 'color(\n  "blue"\n) cube(1);\nsphere(2);\n';
  const out = instrument({ "a.scad": src }).files["a.scad"];
  assert.equal(out.split("\n").length, src.split("\n").length);
  assert.equal(out.split("\n")[3].trimStart().startsWith("color(["), true);
});

test("a file that does not parse is passed through untouched and reported", () => {
  const r = instrument({ "main.scad": "cube(1);\ntranslate([1,0,0] cube(2);\n", "lib.scad": "sphere(1);" });
  assert.deepEqual(r.skipped, ["main.scad"]);
  assert.equal(r.files["main.scad"], "cube(1);\ntranslate([1,0,0] cube(2);\n");
  assert.equal(r.tags.length, 1);
  assert.equal(r.tags[0].file, "lib.scad");
});

test("tag colours decode to the same tag whether OpenSCAD truncates or rounds to 8 bits", () => {
  for (const tag of [1, 2, 255, 256, 65535, 70000, 0xf9d72b]) {
    const channels = [...tagColorExpr(tag).matchAll(/[\d.]+/g)].map((m) => Number(m[0]));
    for (const toByte of [Math.floor, Math.round]) {
      const [r, g, b] = channels.map((c) => toByte(c * 255));
      assert.equal(tagFromRgb((r << 16) | (g << 8) | b, 0xf9d72b), tag);
    }
  }
  // OpenSCAD's default material colour is not a tag.
  assert.equal(tagFromRgb(0xf9d72c, 10), 0);
});

test("unknown calls are library modules; project modules shadow builtins", () => {
  assert.equal(classifyCall("cuboid", new Set()), "library");
  assert.equal(classifyCall("cube", new Set(["cube"])), "transparent");
  assert.equal(classifyCall("rotate_extrude", new Set()), "generator");
});

test("trace maps a cursor to the tags it produces", () => {
  const r = instrument({ "main.scad": main });
  const trace = new TraceIndex(r);
  const at = (needle: string) => trace.tagsAt("main.scad", main.indexOf(needle));
  // A primitive: its own tag.
  assert.deepEqual(at("cube([20"), [1]);
  // A 2D child of an extrusion: the extrusion's tag.
  assert.deepEqual(at("circle(2)"), [2]);
  // A call to the project's module: everything the module body makes.
  assert.deepEqual(at("post(7)"), [5]);
  // A transparent boolean: everything under it, through module bodies.
  assert.deepEqual(at("difference()"), [1, 5]);
  // Inside a module definition but not in a call: the whole module.
  assert.deepEqual(at("module post"), [5]);
  assert.equal(trace.site(4)?.snippet, "cuboid(5)");
});
