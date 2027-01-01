// Slice a mesh with OrcaSlicer's command line, to check the printability checks against a real slicer: its warnings, its view of the mesh, and the G-code read back (src/core/slicer). For evaluation during development, not a tool the agent calls.
//
// The printer is OrcaSlicer's built-in defaults with the settings the checks use written out (nozzle, layer height, build volume) and supports off, run inside a throwaway folder that is also its data folder, so a run never reads or changes the user's own profiles and leaves no log behind.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { bounds, type Mesh } from "@/core/mesh/mesh";
import { writeBinaryStl } from "@/core/mesh/stl";
import { DEFAULT_PRINT, type PrintSettings } from "@/core/analysis/printability";
import { parseGcode, type SlicedPrint } from "@/core/slicer/gcode";

const run = promisify(execFile);

export type Vec3 = [number, number, number];

export type OrcaWarningKind = "floating" | "cantilever" | "overhangs" | "empty-layers" | "outside" | "other";

export interface OrcaRun {
  /** Exit code: 0 when it sliced. */
  code: number;
  /** What it warned about, each with a kind: floating regions, floating cantilevers, large overhangs (all "needs support"), empty layers (it refuses), nothing inside the build volume. */
  warnings: { kind: OrcaWarningKind; text: string }[];
  /** Its reading of the mesh. */
  mesh: { manifold: boolean; openEdges: number; parts: number } | null;
  /** The G-code, read back, when it sliced. */
  print: SlicedPrint | null;
  /** Added to the model's coordinates to put it on the bed: print = model + offset. */
  offset: Vec3;
  seconds: number;
}

/** OrcaSlicer's executable: ORCASLICER_BIN, the macOS app, or orca-slicer on the path; null without one. */
export function findOrcaSlicer(): string | null {
  const candidates = [process.env.ORCASLICER_BIN, "/Applications/OrcaSlicer.app/Contents/MacOS/OrcaSlicer", "/usr/bin/orca-slicer", "/usr/local/bin/orca-slicer"];
  return candidates.find((c) => c && existsSync(c)) ?? null;
}

/** Slice `mesh` standing on its lowest point, centred on the bed, with the checks' settings. `keep` keeps the job's files in that folder. */
export async function sliceWithOrca(mesh: Mesh, opts: { settings?: Partial<PrintSettings>; bin?: string; keep?: string; process?: Record<string, string> } = {}): Promise<OrcaRun> {
  const bin = opts.bin ?? findOrcaSlicer();
  if (!bin) throw new Error("OrcaSlicer not found: set ORCASLICER_BIN.");
  const settings = { ...DEFAULT_PRINT, ...opts.settings };
  const dir = opts.keep ?? (await mkdtemp(join(tmpdir(), "scad-designer-orca-")));
  const started = Date.now();
  try {
    const b = bounds(mesh);
    const offset: Vec3 = [settings.buildVolume[0] / 2 - (b.min[0] + b.max[0]) / 2, settings.buildVolume[1] / 2 - (b.min[1] + b.max[1]) / 2, -b.min[2]];
    const placed = new Float32Array(mesh.positions.length);
    for (let i = 0; i < placed.length; i++) placed[i] = mesh.positions[i] + offset[i % 3];
    const stl = join(dir, "part.stl");
    await writeFile(stl, writeBinaryStl({ positions: placed, indices: mesh.indices }));
    const [bx, by, bz] = settings.buildVolume;
    await writeFile(join(dir, "machine.json"), JSON.stringify({ type: "machine", name: "check machine", from: "User", nozzle_diameter: [String(settings.nozzle)], printable_area: ["0x0", `${bx}x0`, `${bx}x${by}`, `0x${by}`], printable_height: String(bz), layer_change_gcode: "G92 E0" }));
    await writeFile(join(dir, "process.json"), JSON.stringify({ type: "process", name: "check process", from: "User", layer_height: String(settings.layerHeight), initial_layer_print_height: String(settings.layerHeight), enable_support: "0", enable_arc_fitting: "0", ...opts.process }));
    const data = join(dir, "data");
    const common = ["--datadir", data];

    let meshInfo: OrcaRun["mesh"] = null;
    try {
      const info = (await run(bin, [...common, "--info", stl], { timeout: 120_000, cwd: dir })).stdout;
      const field = (k: string) => info.match(new RegExp(`${k}\\s*=\\s*(\\S+)`))?.[1];
      meshInfo = { manifold: field("manifold") === "yes", openEdges: Number(field("open_edges") ?? 0), parts: Number(field("number_of_parts") ?? 1) };
    } catch {
      // No reading of the mesh; the slice still says what it can.
    }

    let code = 0;
    const log = join(dir, "log.txt");
    try {
      await run(bin, [...common, "--load-settings", `${join(dir, "machine.json")};${join(dir, "process.json")}`, "--arrange", "0", "--debug", "2", "--logfile", log, "--slice", "0", "--outputdir", dir, stl], { timeout: 300_000, cwd: dir });
    } catch (e) {
      code = typeof (e as { code?: unknown }).code === "number" ? ((e as { code: number }).code) : -1;
    }
    const warnings = readWarnings(await readFile(log, "utf8").catch(() => ""));
    const gcode = await readFile(join(dir, "plate_1.gcode"), "utf8").catch(() => null);
    return { code, warnings, mesh: meshInfo, print: gcode === null ? null : parseGcode(gcode), offset, seconds: Math.round((Date.now() - started) / 100) / 10 };
  } finally {
    if (!opts.keep) await rm(dir, { recursive: true, force: true });
  }
}

/** The slicing warnings in OrcaSlicer's log, classified. The acceleration notice comes from its default printer, not the part, and is left out. */
export function readWarnings(log: string): OrcaRun["warnings"] {
  const out: OrcaRun["warnings"] = [];
  const seen = new Set<string>();
  for (const raw of log.split("\n")) {
    const line = raw.replace(/^\[[^\]]*\]\s*(\[[^\]]*\]\s*)*/, "").trim();
    const text = line.match(/found (?:NON_CRITICAL )?slicing warnings: (.*)$/)?.[1] ?? (/Nothing to be sliced/.test(line) ? line.replace(/^.*?(Nothing to be sliced)/, "$1") : null);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const kind: OrcaWarningKind = /floating regions/.test(text) ? "floating" : /cantilever/.test(text) ? "cantilever" : /large overhangs|overhang/.test(text) ? "overhangs" : /empty layers/.test(text) ? "empty-layers" : /Nothing to be sliced|outside/.test(text) ? "outside" : "other";
    out.push({ kind, text });
  }
  return out;
}
