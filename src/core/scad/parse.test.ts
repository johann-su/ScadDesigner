import { test } from "node:test";
import assert from "node:assert/strict";
import { callAt, parseScad } from "@/core/scad/parse";

const src = `// a bracket
width = 40; // [10:100]
include <BOSL2/std.scad>

module bracket(w = width) {
  difference() {
    cube([w, 20, 5]);
    translate([10, 10, -1]) cylinder(d = 6, h = 7);
  }
}

#bracket();
if (width > 30) translate([0, 30, 0]) sphere(5); else cube(1);
for (i = [0:2]) translate([i * 10, 0, 0]) cuboid([5, 5, 5]);
function f(x) = x < 0 ? -x : [x, ";", "}"];
`;

test("finds every module instantiation with names, lines and source ranges", () => {
  const p = parseScad(src);
  assert.deepEqual(p.errors, []);
  assert.deepEqual(
    p.calls.map((c) => [c.name, c.line]),
    [
      ["difference", 6],
      ["cube", 7],
      ["translate", 8],
      ["cylinder", 8],
      ["bracket", 12],
      ["translate", 13],
      ["sphere", 13],
      ["cube", 13],
      ["for", 14],
      ["translate", 14],
      ["cuboid", 14],
    ],
  );
  const cyl = p.calls[3];
  assert.equal(src.slice(cyl.nameStart, cyl.argsEnd), "cylinder(d = 6, h = 7)");
  assert.equal(src.slice(cyl.start, cyl.end), "cylinder(d = 6, h = 7);");
});

test("records lexical parents, module membership and modifiers", () => {
  const p = parseScad(src);
  const [difference, cube, translate, cylinder, bracket] = p.calls;
  assert.equal(difference.module, "bracket");
  assert.deepEqual(difference.children.map((c) => c.name), ["cube", "translate"]);
  assert.equal(cylinder.parent, translate);
  assert.equal(cube.parent, difference);
  assert.equal(bracket.modifiers, "#");
  assert.equal(bracket.start, src.indexOf("#bracket"));
  assert.deepEqual(p.modules.map((m) => [m.name, m.calls.map((c) => c.name)]), [["bracket", ["difference"]]]);
  // if/else branches are not call sites; the calls inside them are top level.
  assert.deepEqual(p.topCalls.map((c) => c.name), ["bracket", "translate", "cube", "for"]);
});

test("keeps include paths and skips function bodies whose strings hold ; and }", () => {
  const p = parseScad(src);
  assert.deepEqual(p.includes.map((i) => [i.kind, i.path]), [["include", "BOSL2/std.scad"]]);
  assert.deepEqual(p.functions.map((f) => f.name), ["f"]);
});

test("a typo is reported and the rest of the file still parses", () => {
  // The editor parses on every keystroke; one bad statement must not hide the calls after it.
  const p = parseScad("cube(1);\ntranslate([1,0,0] cube(2);\nsphere(3);\n");
  assert.ok(p.errors.length > 0);
  assert.ok(p.calls.some((c) => c.name === "sphere" && c.line === 3));
});

test("callAt returns the innermost statement under the cursor", () => {
  const p = parseScad(src);
  assert.equal(callAt(p, src.indexOf("d = 6"))?.name, "cylinder");
  assert.equal(callAt(p, src.indexOf("translate([10"))?.name, "translate");
  assert.equal(callAt(p, src.indexOf("width = 40")), null);
});

test("variables are recorded with where they are assigned, and modules and functions with their parameter lists", () => {
  const src = `w = 40;
function f(a, b = 2) = a + b;
module m(x, y = [1, 2]) {
  inner = x * 2;
  translate([0, 0, 0]) { local = 1; cube(local); }
}
m(w);
`;
  const p = parseScad(src);
  assert.deepEqual(p.assignments.map((a) => [a.name, a.line, a.module, a.inCall, src.slice(a.valueStart, a.end).trim()]), [
    ["w", 1, null, false, "40;"],
    ["inner", 4, "m", false, "x * 2;"],
    ["local", 5, "m", true, "1;"],
  ]);
  assert.equal(src.slice(p.modules[0].paramsStart, p.modules[0].paramsEnd), "(x, y = [1, 2])");
  assert.equal(src.slice(p.functions[0].paramsStart, p.functions[0].paramsEnd), "(a, b = 2)");
  assert.equal(src.slice(p.functions[0].nameStart, p.functions[0].paramsStart), "f");
  // The calls are found as before.
  assert.deepEqual(p.calls.map((c) => c.name), ["translate", "cube", "m"]);
});
