import { test } from "node:test";
import assert from "node:assert/strict";
import { missingFilesAreErrors, renderProject } from "@/engine/pipeline";
import type { Engine } from "@/engine/types";

const logs = (log: string): Engine => ({ name: "fake", run: async () => ({ exitCode: 1, log, outputs: {}, ms: 0 }) });

test("an include or use OpenSCAD can't find is an error that says what is missing and why", async () => {
  const out = await renderProject(logs("WARNING: Can't find include file 'BOSL2/std.scad'. in file main.scad, line 1\nWARNING: Can't open library 'parts/gear.scad'. in file main.scad, line 2\n"), { files: { "main.scad": "include <BOSL2/std.scad>\nuse <parts/gear.scad>\ncuboid(3);" }, main: "main.scad" }, { trace: false });
  const [bosl, gear] = out.diagnostics;
  assert.deepEqual([bosl.severity, bosl.line, gear.severity, gear.line], ["error", 1, "error", 2]);
  assert.match(bosl.message, /^Can't find include file 'BOSL2\/std\.scad'\. BOSL2 isn't available to this engine \(npm run fetch:openscad/);
  assert.match(gear.message, /not in the project folder and not installed for this OpenSCAD/);
});

test("other diagnostics pass through as they are", () => {
  const d = [{ severity: "warning" as const, message: 'Ignoring unknown variable "b"', file: "main.scad", line: 3 }];
  assert.deepEqual(missingFilesAreErrors(d), d);
});
