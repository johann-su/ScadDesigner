// Comparison off the main thread: the BVHs, the sampling and the colour-map fields for the latest target and render, and the geometry behind notes (where a note's pin goes, what face a click is on). Meshes are sent once per change and kept here.

import type { Mesh } from "@/core/mesh/mesh";
import { bounds } from "@/core/mesh/mesh";
import { SurfaceQuery } from "@/core/analysis/surface";
import { compareMeshes } from "@/core/analysis/compare";
import { volumeDifference } from "@/core/analysis/volume";
import { deviationField } from "@/core/analysis/field";
import { openEdgeCount, boundsDiagonal } from "@/core/mesh/mesh";
import { unionBounds } from "@/core/raster/raster";
import { CREASE_DEG, faceAt, fitFace, meshAdjacency, partitionFaces, type FaceFit, type MeshAdjacency } from "@/core/analysis/feature";
import { describeCorner, describeEdge, meshTopology } from "@/core/analysis/topology";
import { placeNote, type NoteModel } from "@/core/analysis/place-notes";
import type { MeshTopology } from "@/core/analysis/topology";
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
  | { method: "describe"; on: "model" | "target"; tri: number }
  /** The edges and corners of the model or the target, for note mode to snap to; null when there is no such mesh. */
  | { method: "snap"; on: "model" | "target" };

/** An edge to snap to: its points, and on each side the source tag (0 on the target or an open side) and the face's area — the smaller face is the feature a note is written next to. */
export interface SnapEdge {
  points: Float32Array;
  tags: [number, number];
  areas: [number, number];
  summary: string;
  faces: [string, string];
}

export interface SnapCorner {
  point: [number, number, number];
  tags: number[];
  areas: number[];
  summary: string;
  faces: string[];
}

export interface SnapData {
  /** false for a mesh without clean edges (a scan): nothing to snap to. */
  crisp: boolean;
  edges: SnapEdge[];
  corners: SnapCorner[];
  /** The face of every triangle, to light up the face a note would be on: on the model one line of code's part of it, as notes describe it. */
  faceOf?: Int32Array;
}

export interface Described {
  face: FaceFit;
  /** For a click on the target: the source tag of the model surface nearest it. */
  nearestTag?: number;
}

const ctx = self as unknown as { postMessage(msg: unknown, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent<{ id: number; req: AnalysisRequest }>) => void) | null };

let target: { mesh: Mesh; query?: SurfaceQuery; adjacency?: MeshAdjacency; topology?: MeshTopology; closed: boolean } | null = null;
let model: { mesh: Mesh; tags: Uint32Array | null; query?: SurfaceQuery; adjacency?: MeshAdjacency; topology?: MeshTopology; closed: boolean } | null = null;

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
          ? { mesh: model.mesh, triTags: model.tags ?? new Uint32Array(model.mesh.indices.length / 3), sites: req.sites, query: model.query, adjacency: model.adjacency, topology: model.topology }
          : null;
        const placeCtx = { model: geometry, target, noModel: req.noModel, traceNote: req.traceNote };
        const placed = req.items.map(({ note, ownerTags }) => placeNote(note, ownerTags, placeCtx));
        if (model && geometry) {
          model.query = geometry.query;
          model.adjacency = geometry.adjacency;
          model.topology = geometry.topology;
        }
        return ctx.postMessage({ id, result: placed });
      }
      case "snap": {
        const geom = req.on === "model" ? model : target;
        if (!geom) return ctx.postMessage({ id, result: null });
        const adj = (geom.adjacency ??= meshAdjacency(geom.mesh));
        const topo = (geom.topology ??= meshTopology(geom.mesh, adj));
        if (!topo.crisp) return ctx.postMessage({ id, result: { crisp: false, edges: [], corners: [] } satisfies SnapData });
        const tags = req.on === "model" ? model!.tags : null;
        const summaries = new Map<number, string>();
        const faceWords = (f: number) => {
          if (f < 0) return "open: the mesh has a hole here";
          let w = summaries.get(f);
          if (w === undefined) summaries.set(f, (w = fitFace(geom.mesh, adj, topo.faces[f]).summary));
          return w;
        };
        const tagOf = (tri: number) => (tags && tri >= 0 ? tags[tri] : 0);
        const areaOf = (f: number) => (f >= 0 ? topo.faceArea[f] : Infinity);
        const pos = geom.mesh.positions;
        const edges: SnapEdge[] = topo.edges.map((e, i) => ({
          points: Float32Array.from(e.verts.flatMap((v) => [pos[3 * v], pos[3 * v + 1], pos[3 * v + 2]])),
          tags: [tagOf(e.sideTris[0]), tagOf(e.sideTris[1])],
          areas: [areaOf(e.faces[0]), areaOf(e.faces[1])],
          summary: describeEdge(geom.mesh, topo, i).summary,
          faces: [faceWords(e.faces[0]), faceWords(e.faces[1])],
        }));
        const corners: SnapCorner[] = topo.corners.map((c, i) => {
          const { point, summary } = describeCorner(geom.mesh, topo, i);
          return { point, summary, tags: c.tris.map(tagOf), areas: c.faces.map(areaOf), faces: c.faces.map(faceWords) };
        });
        // On the model a face stops where another line of code takes over, as a note's description does (faceAt within one tag).
        const faceOf = tags ? partitionFaces(adj, CREASE_DEG, (f, g) => tags[f] === tags[g]).faceOf : topo.faceOf.slice();
        return ctx.postMessage({ id, result: { crisp: true, edges, corners, faceOf } satisfies SnapData }, [...edges.map((e) => e.points.buffer as ArrayBuffer), faceOf.buffer as ArrayBuffer]);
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
