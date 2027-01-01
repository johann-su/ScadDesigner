// Check the printability checks against OrcaSlicer: each case is checked (src/core/analysis/printability.ts) and sliced (src/node/orca.ts), and the two are compared place by place (src/core/slicer/agreement.ts).
//
//   npm run check:slicer                       the printability tests' fixtures
//   npm run check:slicer -- --sweeps           and sweeps across each threshold (overhang angle, bridge span, wall and skin thickness, acute tips)
//   npm run check:slicer -- part.scad 'box.scad?width=6&height=36' part.stl
//   --only name,name    --keep <dir>    --json
//
// Needs OrcaSlicer (ORCASLICER_BIN, or the macOS app), and OpenSCAD for .scad files.

import { mkdir, readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { box, combine } from "@/core/mesh/primitives";
import { transformMesh, type Mesh } from "@/core/mesh/mesh";
import { loadMesh } from "@/core/mesh/load";
import { checkPrintability } from "@/core/analysis/printability";
import { compareSlice } from "@/core/slicer/compare";
import { agreement, type Finding } from "@/core/slicer/agreement";
import { findOrcaSlicer, sliceWithOrca } from "@/node/orca";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const only = option("--only")?.split(",");
const keep = option("--keep");
const paths = args.filter((a, i) => !a.startsWith("--") && !["--only", "--keep"].includes(args[i - 1]));

if (!findOrcaSlicer()) {
  console.error("OrcaSlicer not found: install it or set ORCASLICER_BIN.");
  process.exit(1);
}

/** A closed prism: a convex polygon in X/Z (counter-clockwise seen from -Y) run along Y. */
function prismXZ(poly: [number, number][], length: number): Mesh {
  const n = poly.length;
  const positions = new Float32Array([...poly.flatMap(([x, z]) => [x, 0, z]), ...poly.flatMap(([x, z]) => [x, length, z])]);
  const idx: number[] = [];
  for (let i = 1; i + 1 < n; i++) idx.push(0, i, i + 1, n, n + i + 1, n + i);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    idx.push(i, n + i, n + j, i, n + j, j);
  }
  return { positions, indices: new Uint32Array(idx) };
}

function inward(m: Mesh): Mesh {
  const indices = new Uint32Array(m.indices);
  for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  return { positions: m.positions, indices };
}

const aboutX = (deg: number) => {
  const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180);
  return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
};

const cases: { name: string; mesh: () => Promise<Mesh> | Mesh }[] = [
  { name: "plate", mesh: () => box([0, 0, 0], [40, 20, 6]) },
  { name: "tilted 30°", mesh: () => transformMesh(box([0, 0, 0], [20, 10, 10]), aboutX(30)) },
  { name: "floating piece", mesh: () => combine(box([0, 0, 0], [20, 20, 5]), box([30, 0, 10], [36, 20, 12])) },
  { name: "fin 0.6 alone", mesh: () => box([0, 0, 0], [0.6, 20, 10]) },
  { name: "fin 0.3 alone", mesh: () => box([0, 0, 0], [0.3, 20, 10]) },
  { name: "skin 0.15 on the bed", mesh: () => box([0, 0, 0], [20, 20, 0.15]) },
  { name: "too big", mesh: () => box([0, 0, 0], [250, 100, 10]) },
  { name: "open: one triangle missing", mesh: () => ((m) => ({ positions: m.positions, indices: m.indices.slice(3) }))(box([0, 0, 0], [20, 20, 10])) },
  { name: "open: a side missing", mesh: () => ((m) => ({ positions: m.positions, indices: m.indices.filter((_, i) => Math.floor(i / 6) !== 2) }))(box([0, 0, 0], [20, 20, 10])) },
  { name: "45° face", mesh: () => transformMesh(box([0, 0, 0], [20, 10, 10]), aboutX(45)) },
  { name: "sealed cavity", mesh: () => combine(box([0, 0, 0], [40, 20, 10]), inward(box([10, 5, 2], [30, 15, 5]))) },
  { name: "45° wedge", mesh: () => prismXZ([[0, 0], [20, 0], [0, 20]], 10) },
  { name: "tapered fin", mesh: () => prismXZ([[0, 0], [1, 0], [0.55, 14]], 10) },
];

/** A part from OpenSCAD source: sweeps are unions, as real parts are, not meshes laid side by side. */
async function scad(src: string): Promise<Mesh> {
  const { NativeEngine } = await import("@/node/native-engine");
  const { renderProject } = await import("@/engine/pipeline");
  const out = await renderProject((engine ??= new NativeEngine()), { files: { "case.scad": src }, main: "case.scad" }, { trace: false });
  if (!out.ok || !out.mesh) throw new Error(out.diagnostics.map((d) => d.message).join("; ") || "no geometry");
  return out.mesh;
}
let engine: import("@/node/native-engine").NativeEngine | undefined;

if (flag("--sweeps")) {
  // Overhang angle from vertical: a block whose side leans out.
  for (const deg of [40, 45, 50, 55, 58, 60, 62, 65, 70, 75]) {
    cases.push({ name: `overhang ${deg}°`, mesh: () => scad(`rotate([90, 0, 0]) linear_extrude(20) polygon([[0, 0], [10, 0], [10 + 10 * tan(${deg}), 10], [0, 10]]);`) });
  }
  // Flat bridges between two pillars.
  for (const span of [5, 10, 15, 20, 30, 50]) {
    cases.push({ name: `bridge ${span} mm`, mesh: () => scad(`cube([5, 20, 10]); translate([5 + ${span}, 0, 0]) cube([5, 20, 10]); translate([0, 0, 10]) cube([10 + ${span}, 20, 2]);`) });
  }
  // Walls: a fin standing on a base.
  for (const t of [0.1, 0.15, 0.18, 0.2, 0.22, 0.25, 0.3, 0.4, 0.6, 0.8]) {
    cases.push({ name: `fin ${t} on a base`, mesh: () => scad(`cube([20, 20, 2]); translate([10 - ${t} / 2, 2, 0]) cube([${t}, 16, 12]);`) });
  }
  // Skins: a membrane across an opening, at a height where a slicing plane falls inside it or on its face.
  for (const t of [0.1, 0.15, 0.2, 0.3, 0.4]) {
    for (const z0 of [2.5, 2.62]) {
      cases.push({ name: `skin ${t} across an opening at z ${z0}`, mesh: () => scad(`difference() { cube([24, 24, 5]); translate([3, 3, -1]) cube([18, 18, ${z0} + 1]); translate([3, 3, ${z0} + ${t}]) cube([18, 18, 10]); }`) });
    }
  }
  // Acute edges: a wedge lying on the bed, its top face rising from a sharp tip.
  for (const deg of [10, 15, 20, 25, 30]) {
    cases.push({ name: `wedge tip ${deg}°`, mesh: () => scad(`rotate([90, 0, 0]) linear_extrude(10) polygon([[0, 0], [20, 0], [0, 20 * tan(${deg})]]);`) });
  }
  // Round undersides.
  cases.push({ name: "cylinder on its side", mesh: () => scad(`translate([0, 0, 5]) rotate([90, 0, 0]) cylinder(r = 5, h = 30, $fn = 64);`) });
  cases.push({ name: "sphere", mesh: () => scad(`translate([0, 0, 10]) sphere(r = 10, $fn = 48);`) });
  cases.push({ name: "horizontal hole ⌀8", mesh: () => scad(`difference() { cube([20, 20, 20]); translate([-1, 10, 10]) rotate([0, 90, 0]) cylinder(d = 8, h = 22, $fn = 48); }`) });
}

for (const p of paths) {
  const [file, query] = p.split("?");
  const set = Object.fromEntries(new URLSearchParams(query ?? "").entries());
  cases.push({
    name: basename(p),
    mesh: async () => {
      if (!file.endsWith(".scad")) return loadMesh(file, new Uint8Array(await readFile(file)));
      const { NativeEngine } = await import("@/node/native-engine");
      const { loadProjectFromDisk } = await import("@/node/project-files");
      const { renderProject } = await import("@/engine/pipeline");
      const parameters = Object.fromEntries(Object.entries(set).map(([k, v]) => [k, Number.isNaN(Number(v)) ? (v === "true" ? true : v === "false" ? false : v) : Number(v)]));
      const out = await renderProject(new NativeEngine(), await loadProjectFromDisk(resolve(file)), { parameters, trace: false });
      if (!out.ok || !out.mesh) throw new Error(out.diagnostics.map((d) => d.message).join("; ") || "no geometry");
      return out.mesh;
    },
  });
}

const tally = new Map<string, number>();
const results: { name: string; findings: Finding[]; seconds: number }[] = [];
for (const c of cases) {
  if (only && !only.some((o) => c.name.includes(o))) continue;
  const mesh = await c.mesh();
  const report = checkPrintability(mesh);
  const dir = keep ? join(keep, c.name.replace(/[^\w.-]+/g, "_")) : undefined;
  if (dir) await mkdir(dir, { recursive: true });
  const run = await sliceWithOrca(mesh, { keep: dir });
  const comparison = run.print ? compareSlice(mesh, run.print, { offset: run.offset }) : null;
  const findings = agreement(report, { ...run, comparison });
  results.push({ name: c.name, findings, seconds: run.seconds });
  for (const f of findings) tally.set(f.agreement, (tally.get(f.agreement) ?? 0) + 1);
  if (flag("--json")) continue;
  const parts = comparison ? ` · covers ${comparison.coveredPct}% of the surface · ${Object.entries(comparison.features).filter(([, v]) => v.e > 0.05).map(([k, v]) => `${k} ${v.e}`).join(", ")}` : "";
  console.log(`\n■ ${c.name}  (${run.seconds} s, exit ${run.code}${run.mesh ? `, ${run.mesh.openEdges} open edges` : ""})${parts}`);
  if (!findings.length) console.log("  nothing flagged by either");
  for (const f of findings) console.log(`  ${mark(f.agreement)} ${f.agreement.padEnd(29)} ${f.issue ? `${f.issue}\n${" ".repeat(34)}→ ` : ""}${f.slicer}`);
}
if (flag("--json")) console.log(JSON.stringify(results, null, 1));
else console.log(`\n${[...tally.entries()].map(([k, v]) => `${v} ${k}`).join(", ")}`);

function mark(a: string): string {
  return a === "agrees" ? "✓" : a === "slicer prints it" ? "?" : a === "not sliced" ? "·" : "!";
}
