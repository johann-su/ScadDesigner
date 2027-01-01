import { test } from "node:test";
import assert from "node:assert/strict";
import { lex } from "@/core/scad/lexer";
import { collectNotes, readNotes } from "@/core/scad/notes";

const lineOf = (src: string, text: string) => src.split("\n").findIndex((l) => l.includes(text)) + 1;

test("the lexer lists comments with where they sit, and a // inside a string is no comment", () => {
  const src = `cube(1); // trails\n/* above */\nsphere(2);\necho("// not one");\n// last`;
  const { comments } = lex(src);
  assert.deepEqual(
    comments.map((c) => [src.slice(c.start, c.end), c.block, c.afterCode, c.next === src.length ? "eof" : src.slice(c.next, c.next + 6)]),
    [
      ["// trails", false, true, "sphere"],
      ["/* above */", true, false, "sphere"],
      ["// last", false, false, "eof"],
    ],
  );
});

test("a note on its own line is about the whole statement below it, children included", () => {
  const src = `difference() {
  cube([40, 30, 10]);
  // @note 3 at [13.25, 15, 3]: counterbore for M4
  translate([10, 15, -1]) cylinder(d = 6.5, h = 12);
}`;
  const { notes, problems } = readNotes("main.scad", src);
  assert.deepEqual(problems, []);
  assert.equal(notes.length, 1);
  const n = notes[0];
  assert.deepEqual([n.kind, n.id, n.at, n.text, n.onTarget, n.line], ["note", 3, [13.25, 15, 3], "counterbore for M4", false, 3]);
  assert.deepEqual([n.owner?.kind, n.owner?.name, n.owner?.line, n.owner?.snippet], ["call", "translate", 4, "translate([10, 15, -1])"]);
  assert.equal(src.slice(n.owner!.nameStart, n.owner!.nameStart + 9), "translate");
});

test("a note at the end of a line is about the statement that starts on that line", () => {
  const src = `difference() {
  translate([28, 8, 4]) cube([8, 14, 7]); // @note 1: 2 mm deeper
  hole(8); hole(30); // @note 2: the second one
}
translate([0, 0, 6])
  cube(5); // @note 4: this cube
`;
  const { notes } = readNotes("main.scad", src);
  assert.deepEqual(
    notes.map((n) => [n.id, n.owner?.name, n.owner?.line, n.owner?.snippet]),
    [
      [1, "translate", 2, "translate([28, 8, 4])"],
      [2, "hole", 3, "hole(30)"],
      [4, "cube", 6, "cube(5)"],
    ],
  );
});

test("a note above a module definition is about the module; above anything else, about no code", () => {
  const src = `// @note 1: every hole
module hole(x) { cylinder(d = x, h = 3); }
// @note 2: not geometry
width = 40; // [10:100]
difference() {
  cube(width);
  // @note 3: dangling
}
module peg() {
  // @note 5: inside a module's body
  cylinder(1);
}
hole(3); // @note 6: a call of the module
// @note 4: nothing after me`;
  const { notes } = readNotes("main.scad", src);
  assert.deepEqual(notes.map((n) => [n.id, n.owner?.kind ?? null, n.owner?.module ?? null]), [[1, "module", null], [2, null, null], [3, null, null], [5, "call", "peg"], [6, "call", null], [4, null, null]]);
  assert.equal(notes[0].owner!.snippet, "module hole(x)");
  assert.match(notes[1].unowned!, /not a call or a module/);
  assert.match(notes[2].unowned!, /last thing in its block/);
  assert.match(notes[5].unowned!, /nothing follows/);
});

test("stacked notes, block comments and doc comments all read, each about the call below", () => {
  const src = `/* @ask 5 at [1, 2, 3]: through or blind?
 * Assuming through. */
// @note 6: and this
/** @note 7 on target at [0, 0, -1.5e1]: the underside */
cube(1);`;
  const { notes, problems } = readNotes("main.scad", src);
  assert.deepEqual(problems, []);
  assert.deepEqual(notes.map((n) => [n.kind, n.id, n.owner?.line]), [["ask", 5, 5], ["note", 6, 5], ["note", 7, 5]]);
  assert.equal(notes[0].text, "through or blind?\nAssuming through.");
  assert.deepEqual([notes[2].onTarget, notes[2].at], [true, [0, 0, -15]]);
});

test("a note says whether it is on a face, an edge or a corner, of the model or the target", () => {
  const src = `// @note 1 on edge at [5, 0, 5]: chamfer 0.5
// @note 2 on target corner at [40, 0, 5]: sharp here
// @note 3 on corner: round it
// @note 4 on target at [1, 2, 3]: a face of the target
// @note 5: a face
cube(1);`;
  const { notes, problems } = readNotes("main.scad", src);
  assert.deepEqual(problems, []);
  assert.deepEqual(notes.map((n) => [n.id, n.onTarget, n.element]), [[1, false, "edge"], [2, true, "corner"], [3, false, "corner"], [4, true, "face"], [5, false, "face"]]);
});

test("one note can be at several places, each an edge, corner or face", () => {
  const src = `// @note 3 on edge at [7, 10, 5] [27, 10, 5]: chamfer both rims
// @note 4 on edge at [40, 0, 5] corner [0, 20, 20] face[1,2,3]: round these
// @note 5 on target at [1, 2, 3] [4, 5, 6]: leave these out
// @note 6 at [1, 2, 3] [4, 5]: one is not a point
cube(1);`;
  const { notes, problems } = readNotes("main.scad", src);
  assert.deepEqual(problems.map((p) => p.line), [4]);
  assert.deepEqual(notes.map((n) => [n.id, n.onTarget, n.locations]), [
    [3, false, [{ element: "edge", at: [7, 10, 5] }, { element: "edge", at: [27, 10, 5] }]],
    [4, false, [{ element: "edge", at: [40, 0, 5] }, { element: "corner", at: [0, 20, 20] }, { element: "face", at: [1, 2, 3] }]],
    [5, true, [{ element: "face", at: [1, 2, 3] }, { element: "face", at: [4, 5, 6] }]],
  ]);
  // The first place is also the note's own element and point.
  assert.deepEqual([notes[1].element, notes[1].at], ["edge", [40, 0, 5]]);
  assert.deepEqual(readNotes("m.scad", "// @note 1: no place\ncube(1);").notes[0].locations, []);
});

test("the head is optional: without a colon, or with one in the text, the rest is the text", () => {
  const src = `// @note make it bigger
// @note the ratio should be 2:1
// @note 3: fine
// @done 4
cube(1);`;
  const { notes, problems } = readNotes("main.scad", src);
  assert.deepEqual(problems, []);
  assert.deepEqual(notes.map((n) => [n.kind, n.id, n.text]), [["note", null, "make it bigger"], ["note", null, "the ratio should be 2:1"], ["note", 3, "fine"], ["done", 4, ""]]);
});

test("a note that cannot be read is a problem with its line, not a note; other comments are ignored", () => {
  const src = `// @note 3 at [1, 2]: two numbers
// @note 4 on tagret: typo
// @ask 5:
// @note 6 at [1, 2, ]: an empty coordinate
// mail me@example.com
// @notes are not notes
// note: neither is this
echo("// @note 9: inside a string");
cube(1);`;
  const { notes, problems } = readNotes("main.scad", src);
  assert.deepEqual(notes, []);
  assert.deepEqual(problems.map((p) => p.line), [1, 2, 3, 4]);
  assert.match(problems[0].message, /not a point/);
  assert.match(problems[3].message, /not a point/);
  assert.match(problems[2].message, /empty @ask/);
});

test("notes across files are numbered, answers join their questions, and clashes are reported", () => {
  const main = `include <parts.scad>
// @note 2: first
cube(1);
// @note: unnumbered
sphere(1);
// @ask 7: which side?
// @answer 7: the left one
// @answer: and the top
// @answer 8: to nothing
`;
  const parts = `// @note 2: clash
module part() { cube(2); }
// @ask: unnumbered question
cylinder(1);
// @answer: yes
`;
  const { notes, problems } = collectNotes({ "main.scad": main, "parts.scad": parts, "logo.svg": "// @note 1: not scad" });
  assert.deepEqual(
    notes.map((n) => [n.file, n.kind, n.id, n.pin, n.answer ?? null]),
    [
      ["main.scad", "note", 2, 2, null],
      ["main.scad", "note", null, 8, null],
      ["main.scad", "ask", 7, 7, "the left one\nand the top"],
      ["parts.scad", "note", 2, 2, null],
      ["parts.scad", "ask", null, 9, "yes"],
    ],
  );
  assert.deepEqual(problems.map((p) => [p.file, p.line]).sort(), [["main.scad", lineOf(main, "to nothing")], ["parts.scad", 1]]);
  assert.match(problems.find((p) => p.file === "parts.scad")!.message, /Number 2 is on more than one note/);
});
