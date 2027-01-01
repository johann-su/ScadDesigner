import { test } from "node:test";
import assert from "node:assert/strict";
import { box, combine, cylinder } from "@/core/mesh/primitives";
import { SurfaceQuery } from "@/core/analysis/surface";
import { compareMeshes } from "@/core/analysis/compare";
import { insideIntervals, lengthOfDifference, volumeDifference } from "@/core/analysis/volume";
import { axisPlane, describeLoop, sectionMesh } from "@/core/analysis/section";
import { deviationField, refine } from "@/core/analysis/field";
import { sampleSurface } from "@/core/analysis/sample";
import { bounds, volume, type Mesh } from "@/core/mesh/mesh";

test("signed distance is positive outside and negative inside, also just past a convex edge", () => {
  const q = new SurfaceQuery(box([0, 0, 0], [10, 10, 10]));
  assert.equal(q.closest(5, 5, 12)!.signed, 2);
  assert.equal(q.closest(5, 5, 8)!.signed, -2);
  // Closest point is the edge x=10,z=10: a face normal alone gets this sign wrong half the time.
  const edge = q.closest(11, 5, 11)!;
  assert.ok(edge.signed > 0);
  assert.ok(Math.abs(edge.distance - Math.SQRT2) < 1e-6);
  // Closest point is a corner.
  assert.ok(q.closest(11, 11, 11)!.signed > 0);
  assert.ok(q.closest(9.5, 9.5, 9.5)!.signed < 0);
});

test("surface sampling is spread by area and the same on every run", () => {
  // A flat face made of two triangles must get its share, however few triangles it has.
  const m = box([0, 0, 0], [10, 10, 1]);
  const a = sampleSurface(m, 2000, 7);
  const b = sampleSurface(m, 2000, 7);
  assert.deepEqual(a.points, b.points);
  const top = [...Array(a.count).keys()].filter((i) => Math.abs(a.points[3 * i + 2] - 1) < 1e-6).length;
  // Top face is 100 of the 240 mm² total.
  assert.ok(Math.abs(top / a.count - 100 / 240) < 0.02);
});

test("a model identical to the target matches within tolerance everywhere", () => {
  const target = box([0, 0, 0], [20, 10, 5]);
  const r = compareMeshes({ target, model: box([0, 0, 0], [20, 10, 5]) }, { tolerance: 0.05, samples: 5000 });
  assert.equal(r.target.withinPct, 100);
  assert.equal(r.model.withinPct, 100);
  assert.deepEqual(r.hotspots, []);
});

test("a missing boss is 'missing' material at the boss; an uncut hole is 'excess' at the hole", () => {
  // Target: plate with a boss on top. Model: the plate only.
  const plate = box([0, 0, 0], [40, 20, 4]);
  const boss = box([25, 5, 4], [35, 15, 10]);
  const r = compareMeshes(
    { target: combine(plate, boss), model: plate, modelTags: new Uint32Array(12).fill(1) },
    { tolerance: 0.1, samples: 20000 },
  );
  const missing = r.hotspots.find((h) => h.kind === "missing" && h.side === "target");
  assert.ok(missing, "boss reported");
  assert.ok(missing.center[0] > 24 && missing.center[0] < 36 && missing.center[2] > 4);
  assert.ok(missing.peak > 5.5, "boss top is ~6 mm above the plate");
  assert.ok(missing.tags.some((t) => t.tag === 1), "nearest model surface is the plate's tag");
  assert.ok(r.target.missingPct > 10);

  // Target: plate with a through hole. Model: the plate with no hole.
  const holed = combine(box([0, 0, 0], [40, 20, 4]), flipped(cylinder([20, 10], 3, -1, 5)));
  const r2 = compareMeshes({ target: holed, model: plate }, { tolerance: 0.1, samples: 20000 });
  assert.ok(r2.hotspots.some((h) => h.kind === "excess" && Math.abs(h.center[0] - 20) < 2 && Math.abs(h.center[1] - 10) < 2));
});

test("per-tag fit tells which source call is off", () => {
  // Model = plate (tag 1) + a boss (tag 2) that is 1 mm too tall.
  const plate = box([0, 0, 0], [40, 20, 4]);
  const target = combine(plate, box([25, 5, 4], [35, 15, 10]));
  const model = combine(plate, box([25, 5, 4], [35, 15, 11]));
  const tags = new Uint32Array(24);
  tags.fill(1, 0, 12);
  tags.fill(2, 12, 24);
  const r = compareMeshes({ target, model, modelTags: tags }, { tolerance: 0.1, samples: 20000 });
  const [worst] = r.tags;
  assert.equal(worst.tag, 2);
  assert.ok(worst.worst < -0.9, "boss overshoots by ~1 mm");
  assert.ok(r.tags.find((t) => t.tag === 1)!.rms < 0.01);
});

test("volume difference finds the missing boss volume from any ray direction", () => {
  const plate = box([0, 0, 0], [40, 20, 4]);
  const target = combine(plate, box([25, 5, 4], [35, 15, 10]));
  const tq = new SurfaceQuery(target);
  const mq = new SurfaceQuery(plate);
  const v = volumeDifference(tq, mq, bounds(target), { raysPerAxis: 80 });
  // 10 x 10 x 6 = 600 mm³.
  assert.ok(Math.abs(v.missing - 600) < 15, `missing ${v.missing}`);
  assert.ok(v.excess < 1);
  for (const p of v.perAxis) assert.ok(Math.abs(p.missing - 600) < 25, `${p.axis}: ${p.missing}`);
});

test("interval helpers: winding counts edges hit twice once, and differences subtract", () => {
  // A ray grazing an edge hits both triangles: enter, enter, leave, leave is one interval.
  assert.deepEqual(insideIntervals([{ t: 1, enter: 1 }, { t: 1, enter: 1 }, { t: 4, enter: -1 }, { t: 4, enter: -1 }]), [[1, 4]]);
  assert.equal(lengthOfDifference([[0, 10]], [[2, 3], [5, 6]]), 8);
  assert.equal(lengthOfDifference([[0, 2], [4, 6]], [[1, 5]]), 2);
});

test("a section reads outlines as squares and holes as circles, with holes clockwise", () => {
  const holed = combine(box([0, 0, 0], [40, 20, 4]), flipped(cylinder([20, 10], 3, -1, 5, 96)));
  const s = sectionMesh(holed, axisPlane("z", 2));
  assert.equal(s.loops.length, 2);
  const [outline, hole] = s.loops;
  assert.deepEqual(outline.shape, { kind: "rectangle", min: [0, 0], max: [40, 20] });
  assert.ok(outline.area > 0);
  assert.equal(hole.shape.kind, "circle");
  if (hole.shape.kind === "circle") {
    assert.deepEqual(hole.shape.center, [20, 10]);
    // A 96-gon inscribed in r=3: vertices on r=3, chords inside — the fit lands just under 3.
    assert.ok(Math.abs(hole.shape.r - 3) < 0.002);
  }
  assert.ok(hole.area < 0);
});

test("front-view sections use x across and z up", () => {
  const s = sectionMesh(box([0, 0, 0], [40, 20, 4]), axisPlane("y", 10));
  assert.deepEqual(s.loops[0].shape, { kind: "rectangle", min: [0, 0], max: [40, 4] });
  assert.ok(s.loops[0].area > 0);
});

test("describeLoop leaves irregular outlines as polygons", () => {
  const shape = describeLoop([[0, 0], [10, 0], [10, 5], [4, 8], [0, 5]]);
  assert.equal(shape.kind, "polygon");
});

test("refine subdivides only large triangles and keeps the original corners", () => {
  const m = box([0, 0, 0], [10, 10, 10]);
  const r = refine(m, 2.5);
  assert.deepEqual(r.positions.subarray(0, 24), m.positions);
  // Every refined triangle's edges are at most ~2.5 * sqrt(2) (the diagonal grid lines).
  assert.ok(r.indices.length / 3 > 12 * 16);
  const field = deviationField(m, new SurfaceQuery(box([0, 0, 0], [10, 10, 11])), 1, 2.5);
  // Target top face is 1 mm below the model's: the map there reads -1 (excess).
  const top = [...Array(field.values.length).keys()].filter((i) => field.positions[3 * i + 2] === 10 && field.positions[3 * i] > 1 && field.positions[3 * i] < 9 && field.positions[3 * i + 1] > 1 && field.positions[3 * i + 1] < 9);
  assert.ok(top.length > 4);
  for (const i of top) assert.ok(Math.abs(field.values[i] + 1) < 1e-5);
});

test("primitives are closed and outward-wound", () => {
  assert.ok(Math.abs(volume(box([0, 0, 0], [2, 3, 4])) - 24) < 1e-6);
  assert.ok(volume(cylinder([0, 0], 1, 0, 1, 64)) > 3.1);
});

function flipped(m: Mesh): Mesh {
  const indices = new Uint32Array(m.indices);
  for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  return { positions: m.positions, indices };
}

test("a loop simplified to a point budget keeps its corners and says how far it moved", async () => {
  const { simplifyToCount } = await import("@/core/analysis/section");
  // A 40 × 20 rectangle with its corners rounded (R3, 64 points a corner): 256 points.
  const pts: [number, number][] = [];
  const corners: [number, number, number][] = [[37, 17, 0], [3, 17, 90], [3, 3, 180], [37, 3, 270]];
  for (const [cx, cy, a0] of corners) for (let i = 0; i < 64; i++) {
    const a = ((a0 + (90 * i) / 63) * Math.PI) / 180;
    pts.push([cx + 3 * Math.cos(a), cy + 3 * Math.sin(a)]);
  }
  const fit = simplifyToCount(pts, 40);
  assert.ok(fit.points.length <= 40 && fit.points.length >= 8, `${fit.points.length} points`);
  assert.ok(fit.epsilon > 0 && fit.epsilon < 0.1, `within ${fit.epsilon}`);
  // The extent is kept: the outermost points of each side survive.
  const xs = fit.points.map((p) => p[0]), ys = fit.points.map((p) => p[1]);
  assert.ok(Math.abs(Math.min(...xs)) < 0.05 && Math.abs(Math.max(...xs) - 40) < 0.05 && Math.abs(Math.min(...ys)) < 0.05 && Math.abs(Math.max(...ys) - 20) < 0.05);
  // A loop that fits is left alone.
  assert.deepEqual(simplifyToCount(pts.slice(0, 10), 40), { points: pts.slice(0, 10), epsilon: 0 });
});
