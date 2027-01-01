// The FDM check against a real slicer: each case is checked, sliced with OrcaSlicer and compared place by place (src/core/slicer/agreement.ts). If one fails after an OrcaSlicer upgrade, the slicer's judgement moved, not just our code. Skipped without OrcaSlicer (set ORCASLICER_BIN) or OpenSCAD (OPENSCAD_BIN).

import { test } from "node:test";
import assert from "node:assert/strict";
import { NativeEngine } from "@/node/native-engine";
import { findOrcaSlicer, sliceWithOrca } from "@/node/orca";
import { renderProject } from "@/engine/pipeline";
import { checkPrintability } from "@/core/analysis/printability";
import { compareSlice } from "@/core/slicer/compare";
import { agreement } from "@/core/slicer/agreement";

const engine = new NativeEngine();
const skip = !findOrcaSlicer() ? "OrcaSlicer not found (set ORCASLICER_BIN)" : !(await engine.available()) ? "openscad not found (set OPENSCAD_BIN)" : false;

async function judge(src: string) {
  const out = await renderProject(engine, { files: { "case.scad": src }, main: "case.scad" }, { trace: false });
  assert.ok(out.mesh, out.diagnostics.map((d) => d.message).join("; "));
  const report = checkPrintability(out.mesh);
  const run = await sliceWithOrca(out.mesh);
  const findings = agreement(report, { ...run, comparison: run.print ? compareSlice(out.mesh, run.print, { offset: run.offset }) : null });
  return { issues: report.issues.map((i) => `${i.severity} ${i.kind}`), findings, disagree: findings.filter((f) => f.agreement !== "agrees").map((f) => `${f.agreement}: ${f.issue ?? ""} → ${f.slicer}`) };
}

test("a piece starting in mid-air: the slicer refuses it too", { skip, timeout: 60_000 }, async () => {
  const r = await judge("cube([20, 20, 5]); translate([30, 0, 10]) cube([6, 20, 2]);");
  assert.deepEqual(r.issues, ["error floating"]);
  assert.deepEqual(r.disagree, []);
});

test("a wall under half a line: the slicer drops it; one of 0.3 mm it prints, as the warning says", { skip, timeout: 60_000 }, async () => {
  const dropped = await judge("cube([20, 20, 2]); translate([9.925, 2, 0]) cube([0.15, 16, 12]);");
  assert.deepEqual([dropped.issues, dropped.disagree], [["error thin-wall"], []]);
  assert.match(dropped.findings[0].slicer, /^drops it/);
  const printed = await judge("cube([20, 20, 2]); translate([9.85, 2, 0]) cube([0.3, 16, 12]);");
  assert.deepEqual([printed.issues, printed.disagree], [["warning thin-wall"], []]);
});

test("an overhang at 70° is one for the slicer too; at 50° neither flags anything", { skip, timeout: 60_000 }, async () => {
  const steep = await judge("rotate([90, 0, 0]) linear_extrude(20) polygon([[0, 0], [10, 0], [10 + 10 * tan(70), 10], [0, 10]]);");
  assert.deepEqual([steep.issues, steep.disagree], [["warning overhang"], []]);
  assert.match(steep.findings[0].slicer, /overhang wall/);
  const gentle = await judge("rotate([90, 0, 0]) linear_extrude(20) polygon([[0, 0], [10, 0], [10 + 10 * tan(50), 10], [0, 10]]);");
  assert.deepEqual([gentle.issues, gentle.findings], [[], []]);
});

test("a skin thinner than a layer prints only where a slicing height falls inside it", { skip, timeout: 60_000 }, async () => {
  const membrane = (z0: number) => `difference() { cube([24, 24, 5]); translate([3, 3, -1]) cube([18, 18, ${z0} + 1]); translate([3, 3, ${z0} + 0.15]) cube([18, 18, 10]); }`;
  // Slicing heights at 0.1, 0.3, … 2.5, 2.7: a skin from 2.5 to 2.65 has one only on its face and is dropped; one from 2.62 to 2.77 holds 2.7 and prints.
  const lost = await judge(membrane(2.5));
  assert.match(lost.findings.find((f) => f.issue?.startsWith("warning thin-wall"))!.slicer, /^drops it/);
  const kept = await judge(membrane(2.62));
  assert.match(kept.findings.find((f) => f.issue?.startsWith("warning thin-wall"))!.slicer, /^prints it/);
});
