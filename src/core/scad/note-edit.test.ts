import { test } from "node:test";
import assert from "node:assert/strict";
import { parseScad } from "@/core/scad/parse";
import { collectNotes, readNotes } from "@/core/scad/notes";
import { closeNote, formatNote, insertAnswer, insertNoteAbove, insertTargetNote, nextNoteId, removeNotes, setNoteDone, setNoteLocations } from "@/core/scad/note-edit";

const callNamed = (src: string, name: string, nth = 0) => parseScad(src).calls.filter((c) => c.name === name)[nth];
const shape = (src: string) => parseScad(src).calls.map((c) => [c.name, c.parent?.name ?? null]);

test("a note is written as a line comment, or a block comment for several lines, with its head", () => {
  assert.equal(formatNote({ kind: "note", id: 3, at: [13.254, 15, -0.5], text: "counterbore for M4" }), "// @note 3 at [13.25, 15, -0.5]: counterbore for M4");
  assert.equal(formatNote({ kind: "note", id: 6, onTarget: true, at: [1, 2, 3], text: " fill this " }), "// @note 6 on target at [1, 2, 3]: fill this");
  assert.equal(formatNote({ kind: "note", id: 4, text: "first\nsecond */ third" }, false, "  "), "/* @note 4: first\n     second * / third */");
  assert.equal(formatNote({ kind: "done", id: 4, text: "" }), "// @done 4");
  assert.equal(formatNote({ kind: "note", id: 7, element: "edge", at: [5, 0, 5], text: "chamfer" }), "// @note 7 on edge at [5, 0, 5]: chamfer");
  assert.equal(formatNote({ kind: "note", id: 8, onTarget: true, element: "corner", at: [1, 2, 3], text: "x" }), "// @note 8 on target corner at [1, 2, 3]: x");
  assert.equal(formatNote({ kind: "answer", id: null, text: "yes" }, true), "/* @answer: yes */");
});

test("a note for the call that made a face goes on its own line above the statement, and reads back as about it", () => {
  const src = `difference() {
  cube([40, 30, 10]);
  translate([10, 15, -1]) cylinder(d = 6.5, h = 12);
}
`;
  const { src: out, start } = insertNoteAbove(src, callNamed(src, "cylinder"), { kind: "note", id: 3, at: [13.25, 15, 3], text: "counterbore for M4" });
  assert.equal(out, src.replace("  translate(", "  // @note 3 at [13.25, 15, 3]: counterbore for M4\n  translate("));
  assert.equal(out.slice(start, start + 8), "// @note");
  assert.deepEqual(shape(out), shape(src));
  const [n] = readNotes("main.scad", out).notes;
  assert.deepEqual([n.id, n.at, n.text, n.owner?.name, n.owner?.line], [3, [13.25, 15, 3], "counterbore for M4", "translate", 4]);
});

test("where other code comes first on the line, the note is a block comment right in front of the statement", () => {
  const src = `difference() { translate([0, -20, 0]) cube([40, 10, 4]); hole(8); hole(30); }\n`;
  const { src: out } = insertNoteAbove(src, callNamed(src, "cube"), { kind: "note", id: 5, at: [1, -15, 4], text: "thinner" });
  assert.equal(out, "difference() { /* @note 5 at [1, -15, 4]: thinner */ translate([0, -20, 0]) cube([40, 10, 4]); hole(8); hole(30); }\n");
  assert.deepEqual(shape(out), shape(src));
  assert.equal(readNotes("main.scad", out).notes[0].owner?.snippet, "translate([0, -20, 0])");

  // In a module defined on one line, in front of its body.
  const mod = `module hole(x) translate([x, 5, -1]) cylinder(d = 3, h = 12);\n`;
  const { src: m } = insertNoteAbove(mod, callNamed(mod, "cylinder"), { kind: "note", id: 1, text: "countersink" });
  assert.equal(readNotes("main.scad", m).notes[0].owner?.name, "translate");
});

test("in a statement spread over lines, the note goes right above the line that made the face", () => {
  const src = `translate([1, 2, 3])\n  rotate([0, 0, 45])\n    cube(5);\n`;
  const { src: out } = insertNoteAbove(src, callNamed(src, "cube"), { kind: "note", id: 2, text: "bigger" });
  assert.equal(out, `translate([1, 2, 3])\n  rotate([0, 0, 45])\n    // @note 2: bigger\n    cube(5);\n`);
  assert.equal(readNotes("main.scad", out).notes[0].owner?.name, "cube");
});

test("a note on the target goes at the top, after the ones there, never right above a parameter", () => {
  const src = `width = 40; // [10:100]\ncube(width);\n`;
  const first = insertTargetNote(src, { kind: "note", id: 1, at: [1, 2, 3], text: "fill this pocket" }).src;
  assert.equal(first, `// @note 1 on target at [1, 2, 3]: fill this pocket\n\nwidth = 40; // [10:100]\ncube(width);\n`);
  const withAsk = first.replace("\n\n", "\n// @ask 2 on target at [0, 0, 0]: logo?\n// @answer 2: leave it out\n\n");
  const second = insertTargetNote(withAsk, { kind: "note", id: 3, at: [4, 5, 6], text: "second" }).src;
  assert.deepEqual(second.split("\n").slice(0, 6), [
    "// @note 1 on target at [1, 2, 3]: fill this pocket",
    "// @ask 2 on target at [0, 0, 0]: logo?",
    "// @answer 2: leave it out",
    "// @note 3 on target at [4, 5, 6]: second",
    "",
    "width = 40; // [10:100]",
  ]);
  const { notes } = collectNotes({ "m.scad": second });
  assert.deepEqual(notes.map((n) => [n.pin, n.onTarget, n.answer ?? null]), [[1, true, null], [2, true, "leave it out"], [3, true, null]]);
});

test("done, open again, answered and removed, each touching nothing else", () => {
  const src = `// @note 1: bigger
cube(1); // @ask 2: through or blind?
sphere(2); /* @note 3: smoother */ cylinder(1);
// @done 4: thicker — it is
`;
  const by = (s: string, id: number) => collectNotes({ "m.scad": s }).notes.find((n) => n.pin === id)!;
  assert.equal(setNoteDone(src, by(src, 1), true), src.replace("@note 1", "@done 1"));
  assert.equal(setNoteDone(src, by(src, 2), true), src.replace("@ask 2", "@done 2"));
  assert.equal(setNoteDone(src, by(src, 4), false), src.replace("@done 4", "@note 4"));

  const answered = insertAnswer(src, by(src, 2), "blind, 8 deep");
  assert.equal(answered, src.replace("through or blind?\n", "through or blind?\n// @answer 2: blind, 8 deep\n"));
  const twice = insertAnswer(answered, by(answered, 2), "and chamfered");
  assert.equal(by(twice, 2).answer, "blind, 8 deep\nand chamfered");

  // A comment on its own line goes with its line; one beside code leaves the code.
  assert.equal(removeNotes(src, [by(src, 1)]), src.replace("// @note 1: bigger\n", ""));
  assert.equal(removeNotes(src, [by(src, 3)]), src.replace("/* @note 3: smoother */ ", ""));
  // A question goes with its answers.
  assert.equal(removeNotes(twice, [by(twice, 2)]), src.replace(" // @ask 2: through or blind?", ""));
  // All done notes at once.
  const done = collectNotes({ "m.scad": src }).notes.filter((n) => n.kind === "done");
  assert.equal(removeNotes(src, done), src.replace("// @done 4: thicker — it is\n", ""));
});

test("a note at several places lists them after at, naming the kind of any that differs from the first", () => {
  const locations = [{ element: "edge" as const, at: [7.084, 10.67, 5] as [number, number, number] }, { element: "edge" as const, at: [27, 10, 5] as [number, number, number] }, { element: "corner" as const, at: [0, 20, 20] as [number, number, number] }];
  assert.equal(formatNote({ kind: "note", id: 3, locations, text: "round these" }), "// @note 3 on edge at [7.08, 10.67, 5] [27, 10, 5] corner [0, 20, 20]: round these");
  assert.equal(formatNote({ kind: "note", id: 5, onTarget: true, locations: [{ element: "face", at: [1, 2, 3] }, { element: "face", at: [4, 5, 6] }], text: "x" }), "// @note 5 on target at [1, 2, 3] [4, 5, 6]: x");
  // And reads back as written.
  const { notes } = collectNotes({ "m.scad": `${formatNote({ kind: "note", id: 3, locations, text: "round these" })}\ncube(1);` });
  assert.deepEqual(notes[0].locations, [{ element: "edge", at: [7.08, 10.67, 5] }, { element: "edge", at: [27, 10, 5] }, { element: "corner", at: [0, 20, 20] }]);
});

test("a note's places are rewritten in place, its number, kind and text kept, beside code too", () => {
  const src = `difference() {
  // @note 3 on edge at [7, 10, 5]: chamfer these
  cube(1); // @ask 4 at [1, 1, 1]: which side?
}
`;
  const by = (s: string, id: number) => collectNotes({ "m.scad": s }).notes.find((n) => n.pin === id)!;
  const added = setNoteLocations(src, by(src, 3), [...by(src, 3).locations, { element: "edge", at: [27, 10, 5] }]);
  assert.equal(added, src.replace("[7, 10, 5]: chamfer", "[7, 10, 5] [27, 10, 5]: chamfer"));
  const ask = setNoteLocations(src, by(src, 4), [{ element: "face", at: [1, 1, 1] }, { element: "corner", at: [1, 1, 0] }]);
  assert.equal(ask, src.replace("@ask 4 at [1, 1, 1]: which", "@ask 4 at [1, 1, 1] corner [1, 1, 0]: which"));
  // Back to one place.
  assert.equal(setNoteLocations(added, by(added, 3), [by(added, 3).locations[1]]), src.replace("[7, 10, 5]", "[27, 10, 5]"));
});

test("a new note's number is past every number on a pin, numbered or not", () => {
  assert.equal(nextNoteId({ "m.scad": "cube(1);" }), 1);
  assert.equal(nextNoteId({ "m.scad": "// @note 4: a\n// @note: b\ncube(1);", "p.scad": "// @done 2: c\nsphere(1);" }), 6);
});

test("closing a note makes it done with what was asked and what was done, keeping its number, places and spot", () => {
  const src = `difference() {
  cube([40, 30, 10]);
  // @note 3 on edge at [40, 0, 5] [40, 30, 5]: chamfer these
  translate([10, 15, -1]) cylinder(d = 6.5, h = 12);
}
cube(5); /* @ask 4 on target at [1, 2, 3]: through or blind? */
`;
  const [edge, ask] = readNotes("main.scad", src).notes;
  const closed = closeNote(src, edge, "chamfered 1 mm on line 4");
  assert.ok(closed.includes("  // @done 3 on edge at [40, 0, 5] [40, 30, 5]: chamfer these — chamfered 1 mm on line 4\n  translate("));
  const back = readNotes("main.scad", closed).notes[0];
  assert.deepEqual([back.kind, back.id, back.element, back.locations.length, back.owner?.name], ["done", 3, "edge", 2, "translate"]);
  // A block comment stays a block comment, beside its code; a question on the target stays on the target.
  const asked = closeNote(src, ask, "made it through");
  assert.ok(asked.includes("cube(5); /* @done 4 on target at [1, 2, 3]: through or blind? — made it through */"));
  // Everything else is as it was.
  assert.equal(asked.replace(/\/\* @done[^*]*\*\//, ""), src.replace(/\/\* @ask[^*]*\*\//, ""));
});
