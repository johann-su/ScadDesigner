// Whether a slicer agrees with the printability checks, place by place: for each issue the checks raise, what the slicer does there; then what the slicer flags or does that no issue explains. For evaluating the checks (scripts/check-against-slicer.mts, src/node/printability.slicer.test.ts).

import type { PrintIssue, PrintReport } from "@/core/analysis/printability";
import { NOT_THE_PART, type SlicedPrint } from "./gcode";
import type { SliceComparison, SliceRegion, Vec3 } from "./compare";

export interface SlicerView {
  code: number;
  warnings: { kind: string; text: string }[];
  mesh: { manifold: boolean; openEdges: number; parts: number } | null;
  print: SlicedPrint | null;
  offset: Vec3;
  comparison: SliceComparison | null;
}

export type Agreement = "agrees" | "slicer prints it" | "slicer flags it, checks don't" | "not sliced";

export interface Finding {
  agreement: Agreement;
  /** The check's issue, as "severity kind: message". */
  issue?: string;
  /** What the slicer said or did. */
  slicer: string;
}

/** Dropped surface smaller than this (mm²) is what rounding to lines and layers loses at edges and tips, not a lost feature. */
export const MIN_DROPPED = 2;

export function agreement(report: PrintReport, s: SlicerView): Finding[] {
  const out: Finding[] = [];
  const has = (kind: string) => s.warnings.filter((w) => w.kind === kind);
  // A strip along an edge (thin in two directions) is what rounding to lines and layers loses at a tip, not a lost feature.
  const dropped = (s.comparison?.dropped ?? []).filter((r) => r.size >= MIN_DROPPED && [0, 1, 2].filter((d) => r.max[d] - r.min[d] < 0.5).length < 2);
  const feature = (name: string) => s.comparison?.features[name];
  const explained = new Set<SliceRegion>();
  const text = (i: PrintIssue) => `${i.severity} ${i.kind}: ${i.message}`;

  for (const i of report.issues) {
    switch (i.kind) {
      case "too-big": {
        const w = has("outside");
        out.push(w.length ? { agreement: "agrees", issue: text(i), slicer: w[0].text } : { agreement: "slicer prints it", issue: text(i), slicer: s.code === 0 ? "sliced it" : `exit ${s.code}` });
        break;
      }
      case "floating": {
        const w = [...has("floating"), ...has("empty-layers")];
        out.push(w.length ? { agreement: "agrees", issue: text(i), slicer: w.map((x) => x.text).join(" / ") } : { agreement: "slicer prints it", issue: text(i), slicer: "no floating-region or empty-layer warning" });
        break;
      }
      case "open": {
        const m = s.mesh;
        const near = [...dropped, ...(s.comparison?.added ?? [])].filter((r) => i.min && i.max && overlaps(r, i.min, i.max, 1));
        near.forEach((r) => explained.add(r));
        // Its reading after the repair it does on loading: 0 open edges means it closed the mesh itself.
        const reading = m ? (m.openEdges === 0 ? "closes it on loading" : `reads ${m.openEdges} open edges`) : "no mesh reading";
        if (!s.print) out.push({ agreement: "not sliced", issue: text(i), slicer: `${reading}; exit ${s.code}` });
        else if (near.length) out.push({ agreement: "agrees", issue: text(i), slicer: `${reading}, and its print differs from the model there: ${near.map((r) => describe(r)).join("; ")}` });
        else out.push({ agreement: i.severity === "warning" ? "agrees" : "slicer prints it", issue: text(i), slicer: `${reading}, and slices the part as the model shows it` });
        break;
      }
      case "overhang": {
        if (!s.print) {
          out.push({ agreement: "not sliced", issue: text(i), slicer: `exit ${s.code}` });
          break;
        }
        // Where the slicer prints overhang walls (lines with little under them) or bridges, it treats the place as an overhang too. Past 60° it would also add support when supports are on; below 65° it still prints ordinary walls there.
        const printed = ["Overhang wall", "Bridge"].filter((k) => s.print?.extrusions.some((e) => e.type === k && i.min && i.max && inBox(e, s.offset, i.min, i.max, 1)));
        out.push(printed.length ? { agreement: "agrees", issue: text(i), slicer: `prints ${printed.join(" and ").toLowerCase()} there` } : { agreement: "slicer prints it", issue: text(i), slicer: "prints ordinary walls there" });
        break;
      }
      case "thin-wall": {
        if (!s.print) {
          out.push({ agreement: "not sliced", issue: text(i), slicer: `exit ${s.code}` });
          break;
        }
        const lost = dropped.filter((r) => i.min && i.max && overlaps(r, i.min, i.max, 0.6));
        lost.forEach((r) => explained.add(r));
        if (lost.length) out.push({ agreement: "agrees", issue: text(i), slicer: `drops it: ${lost.map((r) => describe(r)).join("; ")}` });
        else out.push({ agreement: i.severity === "error" ? "slicer prints it" : "agrees", issue: text(i), slicer: `prints it${widthsNote(s, i)}` });
        break;
      }
      default:
        break;
    }
  }

  // What the slicer flags or does that no issue explains.
  const kinds = new Set(report.issues.map((i) => i.kind));
  for (const w of s.warnings) {
    const covered = (w.kind === "floating" || w.kind === "empty-layers") ? kinds.has("floating") : w.kind === "outside" ? kinds.has("too-big") : (w.kind === "overhangs" || w.kind === "cantilever") ? kinds.has("overhang") : false;
    if (!covered) out.push({ agreement: "slicer flags it, checks don't", slicer: w.text });
  }
  if (s.code !== 0 && !s.warnings.length) out.push({ agreement: "slicer flags it, checks don't", slicer: `it failed (exit ${s.code})` });
  if (s.mesh && s.mesh.openEdges > 0 && !kinds.has("open")) out.push({ agreement: "slicer flags it, checks don't", slicer: `reads ${s.mesh.openEdges} open edges` });
  for (const r of dropped) {
    if (explained.has(r)) continue;
    if (report.issues.some((i) => (i.kind === "thin-wall" || i.kind === "open") && i.min && i.max && overlaps(r, i.min, i.max, 0.6))) continue;
    out.push({ agreement: "slicer flags it, checks don't", slicer: `drops material: ${describe(r)}` });
  }
  for (const r of s.comparison?.added ?? []) {
    if (explained.has(r) || r.size < 1) continue;
    out.push({ agreement: "slicer flags it, checks don't", slicer: `prints outside the model: ${describe(r, "mm of path")}` });
  }
  // Overhang walls where no issue is. A little (the top of a horizontal hole, the edge of a short bridge) is what the checks let pass on purpose: it prints with a little sag.
  const over = feature("Overhang wall");
  const walls = (feature("Outer wall")?.e ?? 0) + (feature("Inner wall")?.e ?? 0);
  if (over && over.e > Math.max(5, 0.02 * walls) && !kinds.has("overhang")) out.push({ agreement: "slicer flags it, checks don't", slicer: `prints overhang walls (${over.e} mm of filament) between ${fmt(over.min)} and ${fmt(over.max)}` });
  return out;
}

/** The line widths the slicer prints with inside an issue's box, when it is narrow there. */
function widthsNote(s: SlicerView, i: PrintIssue): string {
  if (!s.print || !i.min || !i.max) return "";
  const widths = s.print.extrusions.filter((e) => !NOT_THE_PART.test(e.type) && inBox(e, s.offset, i.min!, i.max!, 0.3)).map((e) => e.width);
  if (!widths.length) return " (nothing printed in its box)";
  const lo = Math.min(...widths), hi = Math.max(...widths);
  return `, with lines ${lo === hi ? `${round(lo)}` : `${round(lo)}–${round(hi)}`} mm wide there`;
}

function inBox(e: { x0: number; y0: number; x1: number; y1: number; z: number; height: number }, offset: Vec3, min: Vec3, max: Vec3, pad: number): boolean {
  const x = (e.x0 + e.x1) / 2 - offset[0], y = (e.y0 + e.y1) / 2 - offset[1], z = e.z - e.height / 2 - offset[2];
  return x >= min[0] - pad && x <= max[0] + pad && y >= min[1] - pad && y <= max[1] + pad && z >= min[2] - pad && z <= max[2] + pad;
}

function overlaps(r: SliceRegion, min: Vec3, max: Vec3, pad: number): boolean {
  return [0, 1, 2].every((d) => r.min[d] <= max[d] + pad && r.max[d] >= min[d] - pad);
}

function describe(r: SliceRegion, unit = "mm²"): string {
  return `${r.size} ${unit} between ${fmt(r.min)} and ${fmt(r.max)}`;
}

function fmt(v: Vec3): string {
  return `(${v.map((x) => round(x)).join(", ")})`;
}

function round(v: number): number {
  return Math.round(v * 100) / 100 + 0;
}
