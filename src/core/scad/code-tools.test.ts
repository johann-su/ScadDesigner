import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEdits, EditError, findSymbol, isolateStatement, outline, searchFiles, snippet, topStatements, viewLines } from "@/core/scad/code-tools";
import { parseScad } from "@/core/scad/parse";

const SRC = `include <BOSL2/std.scad>
/* [Plate] */
width = 40; // [10:100]
holes = [[10, 10], [30, 10]];
/* [Hidden] */
$fn = 64;

function inset(p, d = 2) = [p[0] + d, p[1] + d];

module plate(w, t = 5) {
  r = 2;
  difference() {
    cube([w, 20, t]);
    for (h = holes) translate([h[0], h[1], -1]) cylinder(d = 4, h = t + 2);
  }
}

plate(width);
translate([0, 30, 0]) { plate(width / 2); cube(1); }
`;

test("a file is read with line numbers, a page at a time, with overlong lines clipped", () => {
  const v = viewLines(SRC, { offset: 10, limit: 3 });
  assert.deepEqual([v.from, v.to, v.total], [10, 12, 19]);
  assert.equal(v.text, "    10\tmodule plate(w, t = 5) {\n    11\t  r = 2;\n    12\t  difference() {");
  const long = viewLines(`a = [${"1, ".repeat(400)}];\nb = 1;\n`, { maxLineChars: 50 });
  assert.deepEqual(long.clipped, [1]);
  assert.match(long.text, /^ {5}1\ta = \[1, 1, .* … \[\d+ more characters\]\n {5}2\tb = 1;$/);
  // Past the end: the last line.
  assert.equal(viewLines(SRC, { offset: 99 }).from, 19);
});

test("edits replace exact text in order, all or none, and say which lines changed", () => {
  const { text, changed, replacements } = applyEdits(SRC, [
    { oldText: "width = 40;", newText: "width = 60;" },
    { oldText: "cylinder(d = 4, h = t + 2);", newText: "cylinder(d = 4.5, h = t + 2);\n    // countersink next\n" },
  ]);
  assert.ok(text.includes("width = 60;") && text.includes("cylinder(d = 4.5"));
  assert.equal(replacements, 2);
  assert.deepEqual(changed, [{ from: 3, to: 3 }, { from: 14, to: 15 }]);
  // A failing edit leaves nothing applied: the caller only gets an error.
  assert.throws(() => applyEdits(SRC, [{ oldText: "width = 40;", newText: "width = 1;" }, { oldText: "nope", newText: "x" }]), /Edit 2 of 2: old_text was not found/);
});

test("an ambiguous edit names the lines it matches, and replace_all changes every one", () => {
  assert.throws(() => applyEdits(SRC, [{ oldText: "plate(width", newText: "plate(w" }]), /appears 2 times \(lines 18, 19\)/);
  const all = applyEdits(SRC, [{ oldText: "plate(width", newText: "plate(w", replaceAll: true }]);
  assert.equal(all.replacements, 2);
  assert.deepEqual(all.changed, [{ from: 18, to: 19 }]);
});

test("a near miss says how to fix the call: whitespace, line numbers, or where its first line is", () => {
  const msg = (oldText: string) => {
    try {
      applyEdits(SRC, [{ oldText, newText: "x" }]);
    } catch (e) {
      assert.ok(e instanceof EditError);
      return e.message;
    }
    return "";
  };
  assert.match(msg("difference() {\n cube([w, 20, t]);"), /different whitespace is at lines 12–13/);
  assert.match(msg("    13\t    cube([w, 20, t]);"), /line numbers read_file puts in front/);
  assert.match(msg("module plate(w, t = 5) {\n  r = 3;"), /first line is at line 10/);
  assert.match(msg("sphere(5);"), /Read the file again/);
  assert.match(msg(""), /old_text is empty/);
});

test("an edit shows back the changed lines with a little context, gaps marked", () => {
  const s = snippet(SRC, [{ from: 3, to: 3 }, { from: 14, to: 14 }], 1);
  assert.equal(s, "     2\t/* [Plate] */\n     3\twidth = 40; // [10:100]\n     4\tholes = [[10, 10], [30, 10]];\n   ...\n    13\t    cube([w, 20, t]);\n    14\t    for (h = holes) translate([h[0], h[1], -1]) cylinder(d = 4, h = t + 2);\n    15\t  }");
});

test("search finds lines by text or pattern across files, with their numbers", () => {
  const files = { "main.scad": SRC, "lib/util.scad": "module ring(d) { cylinder(d = d); }\n" };
  assert.deepEqual(searchFiles(files, "cylinder(").hits.map((h) => [h.file, h.line]), [["lib/util.scad", 1], ["main.scad", 14]]);
  assert.deepEqual(searchFiles(files, "^module \\w+", { regex: true }).hits.map((h) => h.line), [1, 10]);
  assert.equal(searchFiles(files, "WIDTH", { ignoreCase: true }).total, 3);
  assert.throws(() => searchFiles(files, "(", { regex: true }), /Bad regular expression/);
});

test("the outline lists includes, customizer groups, variables, functions, modules with their parameters, and the geometry at file level", () => {
  const o = outline(SRC).map((e) => `${e.line}${e.endLine ? `-${e.endLine}` : ""} ${e.kind} ${e.text}${e.inModule ? ` (in ${e.inModule})` : ""}`);
  assert.deepEqual(o, [
    "1 include include <BOSL2/std.scad>",
    "2 group [Plate]",
    "3 variable width = 40",
    "4 variable holes = [[10, 10], [30, 10]]",
    "5 group [Hidden]",
    "6 variable $fn = 64",
    "8 function inset(p, d = 2)",
    "10-16 module plate(w, t = 5)",
    "11 variable r = 2 (in plate)",
    "18 geometry plate(width)",
    "19 geometry translate([0, 30, 0]) { plate, cube }",
  ]);
});

test("a symbol's definitions and uses are found by identifier, not in comments or strings", () => {
  const files = { "main.scad": SRC + '// plate is mentioned here\necho("plate");\n' };
  const r = findSymbol(files, "plate", { "main.scad": parseScad(files["main.scad"]) });
  assert.deepEqual(r.definitions.map((d) => [d.kind, d.line]), [["module", 10]]);
  assert.deepEqual(r.references.map((x) => [x.kind, x.line]), [["call", 18], ["call", 19]]);
  const v = findSymbol(files, "holes");
  assert.deepEqual([v.definitions.map((d) => [d.kind, d.line]), v.references.map((x) => [x.kind, x.line])], [[["variable", 4]], [["use", 14]]]);
});

test("a top-level statement is isolated with the root modifier, keeping its transforms; each is named by the comment above it", () => {
  const src = "// Base plate\ncube([20, 20, 2]);\n\ntranslate([0, 0, 5])\n  // not a name: inside the statement\n  sphere(3);\nmodule m() cube(1);\n";
  assert.deepEqual(topStatements(src), [
    { line: 2, snippet: "cube([20, 20, 2]) — Base plate" },
    { line: 4, snippet: "translate([0, 0, 5])" },
  ]);
  const iso = isolateStatement(src, 4);
  assert.ok(iso);
  assert.equal(iso.src, src.replace("translate([0, 0, 5])", "!translate([0, 0, 5])"));
  assert.equal(isolateStatement(src, 3), null);
  assert.equal(isolateStatement(src, 7), null);
});
