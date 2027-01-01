// Comparison off the main thread: the BVHs, the sampling and the colour-map fields for the latest target and render, and the geometry behind notes (where a note's pin goes, what face a click is on). Meshes are sent once per change and kept here.

import type { Mesh } from "@/core/mesh/mesh";
import { bounds } from "@/core/mesh/mesh";
import { SurfaceQuery } from "@/core/analysis/surface";
import { compareMeshes } from "@/core/analysis/compare";
import { volumeDifference } from "@/core/analysis/volume";
import { deviationField } from "@/core/analysis/field";
import { openEdgeCount, boundsDiagonal } from "@/core/mesh/mesh";
import { unionBounds } from "@/core/raster/raster";
import { faceAt, meshAdjacency, type FaceFit, type MeshAdjacency } from "@/core/analysis/feature";
import { placeNote, type NoteModel } from "@/core/analysis/place-notes";
import type { Note } from "@/core/scad/notes";
import type { SourceTag } from "@/core/scad/instrument";

export type AnalysisRequest =
  | { method: "setTarget"; mesh: Mesh | null }
  | { method: "setModel"; mesh: Mesh | null; tags: Uint32Array | null }
  | { method: "compare"; tolerance: number }
  | { method: "fields"; tolerance: number }
  /** Notes read from the rendered sources, with the tags each one's code makes; answered with a PlacedNote per note, in order. */
  | { method: "placeNotes"; items: { note: Note; ownerTags: number[] | null }[]; sites: SourceTag[]; noModel?: string; traceNote?: string }
  /** The face a click landed on, read as a shape; on the target also the model tag nearest it. */
  | { method: "describe"; on: "model" | "target"; tri: number };

export interface Described {
  face: FaceFit;
  /** For a click on the target: the source tag of the model surface nearest it. */
  nearestTag?: number;
}

const ctx = self as unknown as { postMessage(msg: unknown, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent<{ id: number; req: AnalysisRequest }>) => void) | null };

let target: { mesh: Mesh; query?: SurfaceQuery; adjacency?: MeshAdjacency; closed: boolean } | null = null;
let model: { mesh: Mesh; tags: Uint32Array | null; query?: SurfaceQuery; adjacency?: MeshAdjacency; closed: boolean } | null = null;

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
      case "placeNotes": {
        const geometry: NoteModel | null = model
          ? { mesh: model.mesh, triTags: model.tags ?? new Uint32Array(model.mesh.indices.length / 3), sites: req.sites, query: model.query, adjacency: model.adjacency }
          : null;
        const placeCtx = { model: geometry, target, noModel: req.noModel, traceNote: req.traceNote };
        const placed = req.items.map(({ note, ownerTags }) => placeNote(note, ownerTags, placeCtx));
        if (model && geometry) {
          model.query = geometry.query;
          model.adjacency = geometry.adjacency;
        }
        return ctx.postMessage({ id, result: placed });
      }
      case "describe": {
        if (req.on === "model") {
          if (!model) throw new Error("nothing rendered");
          const tags = model.tags;
          const adj = (model.adjacency ??= meshAdjacency(model.mesh));
          const face = faceAt(model.mesh, adj, req.tri, tags ? (t) => tags[t] === tags[req.tri] : undefined);
          return ctx.postMessage({ id, result: { face } satisfies Described });
        }
        if (!target) throw new Error("no target");
        const face = faceAt(target.mesh, (target.adjacency ??= meshAdjacency(target.mesh)), req.tri);
        let nearestTag: number | undefined;
        if (model?.tags) {
          const c = [0, 1, 2].map((d) => [0, 1, 2].reduce((sum, k) => sum + target!.mesh.positions[3 * target!.mesh.indices[3 * req.tri + k] + d], 0) / 3);
          const hit = modelQuery().closest(c[0], c[1], c[2]);
          if (hit && model.tags[hit.tri]) nearestTag = model.tags[hit.tri];
        }
        return ctx.postMessage({ id, result: { face, ...(nearestTag ? { nearestTag } : {}) } satisfies Described });
      }
    }
  } catch (err) {
    ctx.postMessage({ id, error: (err as Error)?.message ?? String(err) });
  }
};
