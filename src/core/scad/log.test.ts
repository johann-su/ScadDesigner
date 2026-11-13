import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLog } from "@/core/scad/log";

// Real output of OpenSCAD 2026.10 for a file with a warning, an echo and a parse error.
const log = `WARNING: undefined operation (undefined + number) in file warn.scad, line 3
ECHO: "x=3"
WARNING: variable "foo" not specified as parameter in file /work/warn.scad, line 5
ERROR: Parser error: syntax error in file err.scad, line 4
Can't parse file 'err.scad'!
Geometries in cache: 3
Current top level object is empty.`;

test("splits OpenSCAD output into located diagnostics and echo lines", () => {
  const { diagnostics, echo } = parseLog(log, (p) => p.replace(/^\/work\//, ""));
  assert.deepEqual(echo, ['"x=3"']);
  assert.deepEqual(diagnostics[0], { severity: "warning", message: "undefined operation (undefined + number)", file: "warn.scad", line: 3 });
  assert.equal(diagnostics[1].file, "warn.scad");
  assert.deepEqual(diagnostics[2], { severity: "error", message: "Parse error: syntax error", file: "err.scad", line: 4 });
  assert.ok(diagnostics.some((d) => d.severity === "error" && d.message.startsWith("Current top level object is empty")));
  // Cache statistics are not diagnostics.
  assert.ok(!diagnostics.some((d) => d.message.includes("cache")));
});

test("diagnostics in library files keep their line but lose the file", () => {
  const { diagnostics } = parseLog("WARNING: bad thing in file /lib/BOSL2/std.scad, line 9", () => undefined);
  assert.deepEqual(diagnostics, [{ severity: "warning", message: "bad thing", line: 9 }]);
});
