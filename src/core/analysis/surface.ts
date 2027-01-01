// Distance queries against a mesh surface, accelerated by three-mesh-bvh.
//
// Signed distance uses angle-weighted pseudo-normals (Bærentzen & Aanæs 2005): the sign of a query point is taken from the normal of whatever feature its closest point lies on — the face, the edge (both faces' normals summed) or the vertex (all faces around it, weighted by their angle there). Using the face normal alone gets the sign wrong just outside every convex edge, which on a CAD part is everywhere. It assumes a closed, consistently wound mesh; on an open scan the sign near a rim is a guess.
//
// The BVH is built `indirect`, so triangle indices it reports are the mesh's own and line up with per-triangle data such as source tags.

import { BufferAttribute, BufferGeometry, DoubleSide, Ray, Vector3 } from "three";
import { MeshBVH, type HitPointInfo } from "three-mesh-bvh";
import { triangleNormals, type Mesh } from "@/core/mesh/mesh";

export interface ClosestHit {
  /** Unsigned distance to the surface. */
  distance: number;
  /** Positive outside the surface (the side its normals point to), negative inside. */
  signed: number;
  tri: number;
  point: [number, number, number];
}

export interface RayHit {
  t: number;
  /** +1 when the ray enters the solid at this hit, -1 when it leaves. */
  enter: 1 | -1;
  /** The triangle hit. */
  tri: number;
}

const EPS = 1e-5;

export class SurfaceQuery {
  readonly bvh: MeshBVH;
  private readonly faceNormals: Float32Array;
  private readonly vertexNormals: Float32Array;
  private readonly edgeIndex = new Map<number, number>();
  private readonly edgeNormals: Float32Array;
  private readonly p = new Vector3();
  private readonly target: HitPointInfo = { point: new Vector3(), distance: 0, faceIndex: 0 };

  constructor(readonly mesh: Mesh) {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(mesh.positions, 3));
    geometry.setIndex(new BufferAttribute(mesh.indices, 1));
    this.bvh = new MeshBVH(geometry, { indirect: true });
    this.faceNormals = triangleNormals(mesh);

    const pos = mesh.positions;
    const t = mesh.indices;
    const nv = pos.length / 3;
    this.vertexNormals = new Float32Array(pos.length);
    const edgeSums: number[] = [];
    for (let f = 0; f < t.length / 3; f++) {
      const nx = this.faceNormals[3 * f], ny = this.faceNormals[3 * f + 1], nz = this.faceNormals[3 * f + 2];
      for (let k = 0; k < 3; k++) {
        const a = t[3 * f + k], b = t[3 * f + ((k + 1) % 3)], c = t[3 * f + ((k + 2) % 3)];
        const angle = cornerAngle(pos, a, b, c);
        this.vertexNormals[3 * a] += angle * nx;
        this.vertexNormals[3 * a + 1] += angle * ny;
        this.vertexNormals[3 * a + 2] += angle * nz;
        const key = a < b ? a * nv + b : b * nv + a;
        let slot = this.edgeIndex.get(key);
        if (slot === undefined) {
          slot = edgeSums.length / 3;
          this.edgeIndex.set(key, slot);
          edgeSums.push(0, 0, 0);
        }
        edgeSums[3 * slot] += nx;
        edgeSums[3 * slot + 1] += ny;
        edgeSums[3 * slot + 2] += nz;
      }
    }
    this.edgeNormals = Float32Array.from(edgeSums);
  }

  closest(x: number, y: number, z: number, maxDistance = Infinity): ClosestHit | null {
    this.p.set(x, y, z);
    const hit = this.bvh.closestPointToPoint(this.p, this.target, 0, maxDistance);
    if (!hit) return null;
    const tri = hit.faceIndex;
    const q = hit.point;
    const n = this.pseudoNormal(tri, q.x, q.y, q.z);
    const dx = x - q.x, dy = y - q.y, dz = z - q.z;
    const side = dx * n[0] + dy * n[1] + dz * n[2];
    const distance = hit.distance;
    return { distance, signed: side < 0 ? -distance : distance, tri, point: [q.x, q.y, q.z] };
  }

  /** Every surface crossing along a ray, sorted, with whether the ray enters or leaves the solid there. */
  rayHits(origin: [number, number, number], dir: [number, number, number]): RayHit[] {
    const ray = new Ray(new Vector3(...origin), new Vector3(...dir).normalize());
    const hits = this.bvh.raycast(ray, DoubleSide) as unknown as { distance: number; faceIndex: number }[];
    const out: RayHit[] = hits.map((h) => {
      const f = h.faceIndex;
      const facing = this.faceNormals[3 * f] * dir[0] + this.faceNormals[3 * f + 1] * dir[1] + this.faceNormals[3 * f + 2] * dir[2];
      return { t: h.distance, enter: facing < 0 ? 1 : -1, tri: f };
    });
    out.sort((a, b) => a.t - b.t);
    return out;
  }

  private pseudoNormal(tri: number, x: number, y: number, z: number): [number, number, number] {
    const t = this.mesh.indices;
    const pos = this.mesh.positions;
    const a = t[3 * tri], b = t[3 * tri + 1], c = t[3 * tri + 2];
    const [u, v, w] = barycentric(pos, a, b, c, x, y, z);
    const nv = pos.length / 3;
    const vertex = (i: number): [number, number, number] => [this.vertexNormals[3 * i], this.vertexNormals[3 * i + 1], this.vertexNormals[3 * i + 2]];
    const edge = (i: number, j: number): [number, number, number] | null => {
      const slot = this.edgeIndex.get(i < j ? i * nv + j : j * nv + i);
      return slot === undefined ? null : [this.edgeNormals[3 * slot], this.edgeNormals[3 * slot + 1], this.edgeNormals[3 * slot + 2]];
    };
    if (u > 1 - EPS) return vertex(a);
    if (v > 1 - EPS) return vertex(b);
    if (w > 1 - EPS) return vertex(c);
    const face: [number, number, number] = [this.faceNormals[3 * tri], this.faceNormals[3 * tri + 1], this.faceNormals[3 * tri + 2]];
    if (u < EPS) return edge(b, c) ?? face;
    if (v < EPS) return edge(a, c) ?? face;
    if (w < EPS) return edge(a, b) ?? face;
    return face;
  }
}

function cornerAngle(pos: Float32Array, a: number, b: number, c: number): number {
  const ux = pos[3 * b] - pos[3 * a], uy = pos[3 * b + 1] - pos[3 * a + 1], uz = pos[3 * b + 2] - pos[3 * a + 2];
  const vx = pos[3 * c] - pos[3 * a], vy = pos[3 * c + 1] - pos[3 * a + 1], vz = pos[3 * c + 2] - pos[3 * a + 2];
  const lu = Math.hypot(ux, uy, uz), lv = Math.hypot(vx, vy, vz);
  if (lu === 0 || lv === 0) return 0;
  return Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / (lu * lv))));
}

/** Barycentric weights of a point (assumed in the triangle's plane) for corners a, b, c. */
function barycentric(pos: Float32Array, a: number, b: number, c: number, x: number, y: number, z: number): [number, number, number] {
  const ax = pos[3 * a], ay = pos[3 * a + 1], az = pos[3 * a + 2];
  const v0x = pos[3 * b] - ax, v0y = pos[3 * b + 1] - ay, v0z = pos[3 * b + 2] - az;
  const v1x = pos[3 * c] - ax, v1y = pos[3 * c + 1] - ay, v1z = pos[3 * c + 2] - az;
  const v2x = x - ax, v2y = y - ay, v2z = z - az;
  const d00 = v0x * v0x + v0y * v0y + v0z * v0z;
  const d01 = v0x * v1x + v0y * v1y + v0z * v1z;
  const d11 = v1x * v1x + v1y * v1y + v1z * v1z;
  const d20 = v2x * v0x + v2y * v0y + v2z * v0z;
  const d21 = v2x * v1x + v2y * v1y + v2z * v1z;
  const denom = d00 * d11 - d01 * d01;
  if (denom === 0) return [1, 0, 0];
  const v = (d11 * d20 - d01 * d21) / denom;
  const w = (d00 * d21 - d01 * d20) / denom;
  return [1 - v - w, v, w];
}
