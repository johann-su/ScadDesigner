// Measurements at a point of a surface, for questions a picture can't answer: how thick the material is behind a face, and how wide the empty space is in front of it (a slot, a hole, the gap to the next part). Both are read along the face's normal by casting a ray, so they are exact for the flat and round faces OpenSCAD and CAD programs make, and approximate on a scan.

import type { SurfaceQuery } from "./surface";

export type Vec3 = [number, number, number];

export interface WallReading {
  /** Material behind the face: from the point, against its normal, to where the ray leaves the solid. null when it never does (an open mesh). */
  thickness: number | null;
  /** Where the ray leaves the solid. */
  thicknessTo?: Vec3;
  /** Empty space in front of the face: along its normal to the next surface, as across a hole or a slot. null when nothing is in front. */
  across: number | null;
  /** Where the ray meets the next surface. */
  acrossTo?: Vec3;
}

/** Hits closer than this to the start are the face the point is on, or its neighbours. */
const SELF = 1e-3;

/** Thickness and clearance at a point on a surface whose outward normal is `normal`. */
export function wallAt(query: SurfaceQuery, point: Vec3, normal: Vec3): WallReading {
  const len = Math.hypot(...normal) || 1;
  const n: Vec3 = [normal[0] / len, normal[1] / len, normal[2] / len];
  const inward: Vec3 = [-n[0], -n[1], -n[2]];
  const along = (d: Vec3, t: number): Vec3 => [round(point[0] + d[0] * t), round(point[1] + d[1] * t), round(point[2] + d[2] * t)];
  const leave = query.rayHits(point, inward).find((h) => h.t > SELF && h.enter === -1);
  const meet = query.rayHits(point, n).find((h) => h.t > SELF);
  return {
    thickness: leave ? round(leave.t) : null,
    ...(leave ? { thicknessTo: along(inward, leave.t) } : {}),
    across: meet ? round(meet.t) : null,
    ...(meet ? { acrossTo: along(n, meet.t) } : {}),
  };
}

function round(v: number): number {
  return Math.round(v * 1000) / 1000 + 0;
}
