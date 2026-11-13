// How far a rendered model is from the target mesh it is meant to recreate, measured both ways and tied back to the source.
//
// Sign convention, used everywhere in the app and the agent tools: deviation is how far the MODEL would have to move outward to meet the target. Positive = the model is short of the target there (material missing, e.g. a boss not yet modelled); negative = the model overshoots (excess material, e.g. a hole not yet cut).
//
// - On target samples: the signed distance from the target point to the model surface (outside the model → positive).
// - On model samples: minus the signed distance from the model point to the target surface (a model surface poking out of the target → negative).
//
// Both directions matter: a missing boss shows up on the target (its surface is outside the model) and a missing hole on the model (its top face spans the target's opening). Model samples carry the source tag of the triangle they lie on, which is what turns "the part is 0.4 mm off" into "the cylinder on line 7 is 0.4 mm off".

import type { Mesh } from "@/core/mesh/mesh";
import { sampleSurface, type SurfaceSamples } from "./sample";
import { summarize, type DeviationStats } from "./stats";
import { SurfaceQuery } from "./surface";

export interface CompareOptions {
  /** ± mm counted as a match. */
  tolerance: number;
  /** Points sampled on each surface (default 30 000). */
  samples?: number;
  /** Points sampled per source tag at least, so small features get their own numbers (default 24). */
  minPerTag?: number;
  seed?: number;
  /** How many hotspots to report (default 12). */
  hotspots?: number;
}

export interface TagFit {
  tag: number;
  samples: number;
  /** Area of the model surface this tag produced, mm². */
  area: number;
  rms: number;
  mean: number;
  /** Signed deviation of largest magnitude. */
  worst: number;
  withinPct: number;
}

export interface Hotspot {
  kind: "missing" | "excess";
  /** Which surface the region was found on. */
  side: "target" | "model";
  center: [number, number, number];
  min: [number, number, number];
  max: [number, number, number];
  /** Area of that surface past the tolerance, mm². */
  area: number;
  /** Mean signed deviation over the region. */
  mean: number;
  /** Signed deviation of largest magnitude, and where. */
  peak: number;
  peakAt: [number, number, number];
  /** Source tags involved, by share of the region: the model's own tags on the model side, the nearest model surface's tags on the target side. */
  tags: { tag: number; share: number }[];
}

export interface CompareResult {
  tolerance: number;
  /** Deviation over the target surface (does the model reach everywhere the target is?). */
  target: DeviationStats;
  /** Deviation over the model surface (is every modelled surface on the target?). */
  model: DeviationStats;
  /** Per source tag, over the model surface it produced. */
  tags: TagFit[];
  hotspots: Hotspot[];
}

export interface CompareInput {
  target: Mesh;
  model: Mesh;
  /** Source tag per model triangle. */
  modelTags?: Uint32Array;
  targetQuery?: SurfaceQuery;
  modelQuery?: SurfaceQuery;
}

export interface SampledDeviation {
  samples: SurfaceSamples;
  deviation: Float32Array;
  /** Source tag per sample: own tag on the model, nearest model tag on the target. */
  tags: Uint32Array;
}

export function compareMeshes(input: CompareInput, opts: CompareOptions): CompareResult {
  const tol = opts.tolerance;
  const count = opts.samples ?? 30_000;
  const targetQuery = input.targetQuery ?? new SurfaceQuery(input.target);
  const modelQuery = input.modelQuery ?? new SurfaceQuery(input.model);
  const tagsOf = input.modelTags;

  // Target side.
  const ts = sampleSurface(input.target, count, opts.seed ?? 1);
  const onTarget: SampledDeviation = { samples: ts, deviation: new Float32Array(ts.count), tags: new Uint32Array(ts.count) };
  for (let i = 0; i < ts.count; i++) {
    const hit = modelQuery.closest(ts.points[3 * i], ts.points[3 * i + 1], ts.points[3 * i + 2]);
    onTarget.deviation[i] = hit ? hit.signed : 0;
    onTarget.tags[i] = hit && tagsOf ? tagsOf[hit.tri] : 0;
  }

  // Model side, topped up so every tag has a few samples of its own.
  const ms = sampleWithTagMinimum(input.model, count, tagsOf, opts.minPerTag ?? 24, (opts.seed ?? 1) + 1);
  const onModel: SampledDeviation = { samples: ms.samples, deviation: new Float32Array(ms.samples.count), tags: new Uint32Array(ms.samples.count) };
  for (let i = 0; i < ms.samples.count; i++) {
    const hit = targetQuery.closest(ms.samples.points[3 * i], ms.samples.points[3 * i + 1], ms.samples.points[3 * i + 2]);
    onModel.deviation[i] = hit ? -hit.signed : 0;
    onModel.tags[i] = tagsOf ? tagsOf[ms.samples.tris[i]] : 0;
  }

  const modelGlobal = onModel.deviation.subarray(0, ms.systematic);
  const result: CompareResult = {
    tolerance: tol,
    target: summarize(onTarget.deviation, tol),
    model: summarize(modelGlobal, tol),
    tags: tagsOf ? tagFits(onModel, ms.systematic, tol) : [],
    hotspots: [
      ...findHotspots(onTarget, "target", tol, ts.areaPerSample),
      ...findHotspots({ ...onModel, deviation: modelGlobal, tags: onModel.tags.subarray(0, ms.systematic) }, "model", tol, ms.samples.areaPerSample),
    ]
      .sort((a, b) => b.area * Math.abs(b.mean) - a.area * Math.abs(a.mean))
      .slice(0, opts.hotspots ?? 12),
  };
  return result;
}

/** Systematic samples first (they alone feed global statistics), then extra ones for tags that got too few. */
function sampleWithTagMinimum(mesh: Mesh, count: number, tags: Uint32Array | undefined, minPerTag: number, seed: number) {
  const base = sampleSurface(mesh, count, seed);
  if (!tags) return { samples: base, systematic: base.count };
  const perTag = new Map<number, number>();
  for (let i = 0; i < base.count; i++) perTag.set(tags[base.tris[i]], (perTag.get(tags[base.tris[i]]) ?? 0) + 1);
  const trisByTag = new Map<number, number[]>();
  for (let f = 0; f < tags.length; f++) {
    const tag = tags[f];
    if (!tag || (perTag.get(tag) ?? 0) >= minPerTag) continue;
    let list = trisByTag.get(tag);
    if (!list) trisByTag.set(tag, (list = []));
    list.push(f);
  }
  if (trisByTag.size === 0) return { samples: base, systematic: base.count };
  const points: number[] = Array.from(base.points);
  const tris: number[] = Array.from(base.tris);
  let extraSeed = seed * 7919;
  for (const [tag, list] of trisByTag) {
    const sub: Mesh = { positions: mesh.positions, indices: new Uint32Array(list.length * 3) };
    list.forEach((f, i) => sub.indices.set(mesh.indices.subarray(3 * f, 3 * f + 3), 3 * i));
    const extra = sampleSurface(sub, minPerTag - (perTag.get(tag) ?? 0), extraSeed++);
    for (let i = 0; i < extra.count; i++) {
      points.push(extra.points[3 * i], extra.points[3 * i + 1], extra.points[3 * i + 2]);
      tris.push(list[extra.tris[i]]);
    }
  }
  return {
    samples: { points: Float32Array.from(points), tris: Uint32Array.from(tris), areaPerSample: base.areaPerSample, count: tris.length },
    systematic: base.count,
  };
}

function tagFits(onModel: SampledDeviation, systematic: number, tol: number): TagFit[] {
  const groups = new Map<number, number[]>();
  for (let i = 0; i < onModel.samples.count; i++) {
    const tag = onModel.tags[i];
    if (!tag) continue;
    let g = groups.get(tag);
    if (!g) groups.set(tag, (g = []));
    g.push(i);
  }
  const out: TagFit[] = [];
  for (const [tag, idx] of groups) {
    const values = idx.map((i) => onModel.deviation[i]);
    const s = summarize(values, tol);
    let worst = 0;
    for (const v of values) if (Math.abs(v) > Math.abs(worst)) worst = v;
    const systematicCount = idx.filter((i) => i < systematic).length;
    out.push({ tag, samples: idx.length, area: systematicCount * onModel.samples.areaPerSample, rms: s.rms, mean: s.mean, worst, withinPct: s.withinPct });
  }
  return out.sort((a, b) => b.rms - a.rms);
}

/** Group the samples past the tolerance into connected regions: two samples are linked when they lie within a few sample spacings of each other. */
export function findHotspots(d: SampledDeviation, side: "target" | "model", tol: number, areaPerSample: number): Hotspot[] {
  const spacing = Math.sqrt(areaPerSample);
  const link = Math.max(3 * spacing, 1e-6);
  const out: Hotspot[] = [];
  for (const kind of ["missing", "excess"] as const) {
    const idx: number[] = [];
    for (let i = 0; i < d.deviation.length; i++) {
      const v = d.deviation[i];
      if (kind === "missing" ? v > tol : v < -tol) idx.push(i);
    }
    if (idx.length === 0) continue;
    const pts = d.samples.points;
    const cell = (i: number) => [Math.floor(pts[3 * i] / link), Math.floor(pts[3 * i + 1] / link), Math.floor(pts[3 * i + 2] / link)];
    const grid = new Map<string, number[]>();
    idx.forEach((i, k) => {
      const key = cell(i).join(",");
      let list = grid.get(key);
      if (!list) grid.set(key, (list = []));
      list.push(k);
    });
    const parent = idx.map((_, k) => k);
    const find = (k: number): number => {
      while (parent[k] !== k) k = parent[k] = parent[parent[k]];
      return k;
    };
    const link2 = link * link;
    idx.forEach((i, k) => {
      const [cx, cy, cz] = cell(i);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        for (const m of grid.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
          if (m <= k) continue;
          const j = idx[m];
          const ex = pts[3 * i] - pts[3 * j], ey = pts[3 * i + 1] - pts[3 * j + 1], ez = pts[3 * i + 2] - pts[3 * j + 2];
          if (ex * ex + ey * ey + ez * ez <= link2) parent[find(m)] = find(k);
        }
      }
    });
    const clusters = new Map<number, number[]>();
    idx.forEach((i, k) => {
      const r = find(k);
      let list = clusters.get(r);
      if (!list) clusters.set(r, (list = []));
      list.push(i);
    });
    for (const members of clusters.values()) {
      // A couple of stray samples is noise, not a feature.
      if (members.length < 3) continue;
      const min: [number, number, number] = [Infinity, Infinity, Infinity];
      const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
      const center: [number, number, number] = [0, 0, 0];
      let sum = 0;
      let peak = 0;
      let peakAt: [number, number, number] = [0, 0, 0];
      const tagCounts = new Map<number, number>();
      for (const i of members) {
        for (let a = 0; a < 3; a++) {
          const v = pts[3 * i + a];
          center[a] += v;
          if (v < min[a]) min[a] = v;
          if (v > max[a]) max[a] = v;
        }
        const v = d.deviation[i];
        sum += v;
        if (Math.abs(v) > Math.abs(peak)) {
          peak = v;
          peakAt = [pts[3 * i], pts[3 * i + 1], pts[3 * i + 2]];
        }
        const tag = d.tags[i];
        if (tag) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      }
      for (let a = 0; a < 3; a++) center[a] /= members.length;
      out.push({
        kind,
        side,
        center,
        min,
        max,
        area: members.length * areaPerSample,
        mean: sum / members.length,
        peak,
        peakAt,
        tags: [...tagCounts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([tag, c]) => ({ tag, share: c / members.length })),
      });
    }
  }
  return out;
}
