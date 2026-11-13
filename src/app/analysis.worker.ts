// Comparison off the main thread: the BVHs, the sampling and the colour-map fields for the latest target and render. Meshes are sent once per change and kept here.

import type { Mesh } from "@/core/mesh/mesh";
import { bounds } from "@/core/mesh/mesh";
import { SurfaceQuery } from "@/core/analysis/surface";
import { compareMeshes } from "@/core/analysis/compare";
import { volumeDifference } from "@/core/analysis/volume";
import { deviationField } from "@/core/analysis/field";
import { openEdgeCount, boundsDiagonal } from "@/core/mesh/mesh";
import { unionBounds } from "@/core/raster/raster";

export type AnalysisRequest =
  | { method: "setTarget"; mesh: Mesh | null }
  | { method: "setModel"; mesh: Mesh | null; tags: Uint32Array | null }
  | { method: "compare"; tolerance: number }
  | { method: "fields"; tolerance: number };

const ctx = self as unknown as { postMessage(msg: unknown, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent<{ id: number; req: AnalysisRequest }>) => void) | null };

let target: { mesh: Mesh; query?: SurfaceQuery; closed: boolean } | null = null;
let model: { mesh: Mesh; tags: Uint32Array | null; query?: SurfaceQuery; closed: boolean } | null = null;

const targetQuery = () => (target!.query ??= new SurfaceQuery(target!.mesh));
const modelQuery = () => (model!.query ??= new SurfaceQuery(model!.mesh));

ctx.onmessage = (e) => {
  const { id, req } = e.data;
  try {
    switch (req.method) {
      case "setTarget":
        target = req.mesh ? { mesh: req.mesh, closed: openEdgeCount(req.mesh) === 0 } : null;
        return ctx.postMessage({ id, result: true });
      case "setModel":
        model = req.mesh ? { mesh: req.mesh, tags: req.tags, closed: openEdgeCount(req.mesh) === 0 } : null;
        return ctx.postMessage({ id, result: true });
      case "compare": {
        if (!target || !model) throw new Error("need a target and a render");
        const result = compareMeshes(
          { target: target.mesh, model: model.mesh, modelTags: model.tags ?? undefined, targetQuery: targetQuery(), modelQuery: modelQuery() },
          { tolerance: req.tolerance, samples: 30_000 },
        );
        const volume = target.closed && model.closed ? volumeDifference(targetQuery(), modelQuery(), unionBounds([bounds(target.mesh), bounds(model.mesh)])) : null;
        return ctx.postMessage({ id, result: { result, volume } });
      }
      case "fields": {
        if (!target || !model) throw new Error("need a target and a render");
        const diag = boundsDiagonal(unionBounds([bounds(target.mesh), bounds(model.mesh)]));
        const edge = Math.max(diag / 160, req.tolerance / 2);
        const t = deviationField(target.mesh, modelQuery(), 1, edge, 350_000);
        const m = deviationField(model.mesh, targetQuery(), -1, edge, 350_000);
        const transfer = [t, m].flatMap((f) => [f.positions.buffer, f.indices.buffer, f.values.buffer, f.sourceTri.buffer]) as ArrayBuffer[];
        return ctx.postMessage({ id, result: { target: t, model: m } }, transfer);
      }
    }
  } catch (err) {
    ctx.postMessage({ id, error: (err as Error)?.message ?? String(err) });
  }
};
