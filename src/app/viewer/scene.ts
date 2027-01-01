// The 3D viewport, imperatively: three.js scene, camera and controls, the model (coloured by source part, plainly, or by deviation), the target (ghost, solid, deviation or hidden), picking and hover readouts, and where note pins stand on the screen. Renders on demand — on camera moves, resizes and content changes — never in a loop. Z is up, as in OpenSCAD.

import {
  AmbientLight, Box3, BufferAttribute, BufferGeometry, Color, DirectionalLight, DoubleSide, EdgesGeometry, GridHelper, Group, MeshBasicMaterial, type Object3D,
  HemisphereLight, LineBasicMaterial, LineSegments, Material, Mesh as ThreeMesh, MeshLambertMaterial, MeshStandardMaterial, PerspectiveCamera,
  Plane, Points, PointsMaterial, CanvasTexture, Raycaster, Scene, Vector2, Vector3, WebGLRenderer, type Intersection,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import type { SnapData } from "../analysis.worker";
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree, type MeshBVH } from "three-mesh-bvh";
import type { Mesh } from "@/core/mesh/mesh";
import type { DeviationField } from "@/core/analysis/field";
import type { Section } from "@/core/analysis/section";
import { deviationColor, MODEL_COLOR, tagColor, TARGET_COLOR, type RGB } from "@/core/colormap";
import { CREASE_DEG } from "@/core/analysis/feature";
import type { ModelMode, TargetMode, ViewName } from "../store";

BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
ThreeMesh.prototype.raycast = acceleratedRaycast;

export interface HoverInfo {
  x: number;
  y: number;
  /** Source tag of the model face under the pointer. */
  tag?: number;
  /** Deviation at the pointer, when a colour map is shown. */
  deviation?: number;
  on: "model" | "target";
  /** In note mode: the edge or corner the pointer snaps to, and the code of the faces that meet there. */
  snap?: { kind: "edge" | "corner"; summary: string; tags: number[] };
  /** Shift is held: a click adds a place to a note. */
  adding?: boolean;
}

/** A click in note mode: the surface it landed on, the triangle (of the model or target mesh, as the store holds it) and the point. */
export interface NoteHit {
  on: "model" | "target";
  tri: number;
  point: [number, number, number];
  tag?: number;
  /** Snapped to an edge or a corner: the point is on it, the tag is that of its smallest face (the feature), and it comes described. */
  element?: "edge" | "corner";
  summary?: string;
  faces?: string[];
}

interface Snap {
  kind: "edge" | "corner";
  on: "model" | "target";
  index: number;
  point: [number, number, number];
  distance: number;
}

/** Something to light up on the model or the target: what a note (or one of its places) is on. */
export interface Mark {
  on: "model" | "target";
  element: "face" | "edge" | "corner";
  /** On the surface (for an edge or a corner: on it). */
  point: [number, number, number];
  /** The triangle clicked, when known: it says the face without searching. */
  tri?: number;
  color: string;
}

type Lit = { on: "model" | "target"; kind: "face" | "edge" | "corner"; index: number };

interface SnapIndex {
  data: SnapData;
  boxes: Float32Array;
  /** The triangles of each face, face by face (faceTris from faceStart[f] to faceStart[f + 1]). */
  faceStart: Int32Array | null;
  faceTris: Int32Array | null;
}

/** How close, in screen pixels, the pointer must come to a corner or an edge to snap to it. */
const SNAP_CORNER_PX = 10;
const SNAP_EDGE_PX = 7;
const SNAP_COLOR = 0xeba712;

/** A pin's place on the canvas, in CSS pixels; hidden when a solid surface lies in front of it. */
export interface PinScreen {
  key: string;
  x: number;
  y: number;
  hidden: boolean;
}

export interface SceneCallbacks {
  onPick(tag: number | null): void;
  onHover(info: HoverInfo | null): void;
  /** `add`: Shift was held, to add a place to a note rather than start one. */
  onNotePick(hit: NoteHit | null, add: boolean): void;
  onPins(pins: PinScreen[]): void;
}

const VIEWS: Record<ViewName, [number, number, number]> = {
  iso: [0.55, -0.7, 0.45],
  top: [0, -0.0001, 1],
  bottom: [0, 0.0001, -1],
  front: [0, -1, 0],
  back: [0, 1, 0],
  left: [-1, 0, 0],
  right: [1, 0, 0],
};

export class SceneController {
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private camera = new PerspectiveCamera(30, 1, 0.1, 100000);
  private controls: OrbitControls;
  private raycaster = new Raycaster();
  private grid: GridHelper | null = null;
  private resize: ResizeObserver;

  private modelGroup = new Group();
  private targetGroup = new Group();
  private model: { mesh: Mesh; tags: Uint32Array; object: ThreeMesh; edges: LineSegments } | null = null;
  private modelField: ThreeMesh | null = null;
  private target: { mesh: Mesh; object: ThreeMesh; edges: LineSegments } | null = null;
  private targetField: ThreeMesh | null = null;
  private fields: { target?: DeviationField; model?: DeviationField } | null = null;

  private modelMode: ModelMode = "source";
  private targetMode: TargetMode = "ghost";
  private emphasis = new Set<number>();
  private frameRequested = false;
  private framed = false;
  private down: { x: number; y: number } | null = null;
  private clipPlane: Plane | null = null;
  private sectionLines: LineSegments[] = [];
  private noteMode = false;
  private pins: { key: string; at: Vector3 }[] = [];
  private pinsSent = "";
  private snapData: { model: SnapIndex | null; target: SnapIndex | null } = { model: null, target: null };
  /** What a click in note mode would pin to, lit up faintly in the colour of the note it would be part of. */
  private hoverLit: { key: string; object: Object3D } | null = null;
  private hoverColor = `#${SNAP_COLOR.toString(16).padStart(6, "0")}`;
  /** What the note being written (or the open note) is on, lit up in its colour. */
  private marks: Mark[] = [];
  private marksGroup = new Group();
  private dotMaterials = new Map<string, PointsMaterial>();

  constructor(private readonly host: HTMLElement, private readonly cb: SceneCallbacks) {
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.localClippingEnabled = true;
    host.appendChild(this.renderer.domElement);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(80, -100, 70);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.addEventListener("change", () => this.requestFrame());
    this.controls.screenSpacePanning = true;

    this.scene.add(new HemisphereLight(0xf4f6fa, 0x8a8f99, 1.6));
    this.scene.add(new AmbientLight(0xffffff, 0.25));
    const key = new DirectionalLight(0xffffff, 1.6);
    key.position.set(0.4, -0.6, 1);
    this.camera.add(key);
    this.scene.add(this.camera, this.modelGroup, this.targetGroup, this.marksGroup);

    const el = this.renderer.domElement;
    el.addEventListener("pointerdown", (e) => (this.down = { x: e.clientX, y: e.clientY }));
    el.addEventListener("pointerup", (e) => {
      if (this.down && Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) < 4) this.pick(e);
      this.down = null;
    });
    el.addEventListener("pointermove", (e) => this.hover(e));
    el.addEventListener("pointerleave", () => {
      this.showHover(null);
      this.cb.onHover(null);
    });

    this.resize = new ResizeObserver(() => this.fitRenderer());
    this.resize.observe(host);
    this.fitRenderer();
  }

  dispose() {
    this.resize.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  setModel(mesh: Mesh | null, tags: Uint32Array | null) {
    if (this.model) {
      this.modelGroup.remove(this.model.object, this.model.edges);
      this.model.object.geometry.disposeBoundsTree();
      this.model.object.geometry.dispose();
      this.model.edges.geometry.dispose();
      this.model = null;
    }
    if (mesh && tags) {
      const geometry = flatGeometry(mesh);
      geometry.computeBoundsTree();
      const object = new ThreeMesh(geometry, new MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.78, metalness: 0, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
      const edges = new LineSegments(new EdgesGeometry(geometry, CREASE_DEG), new LineBasicMaterial({ color: 0x1d232b, transparent: true, opacity: 0.55 }));
      this.model = { mesh, tags, object, edges };
      this.modelGroup.add(object, edges);
      this.recolorModel();
      if (!this.framed) this.frameAll();
    }
    this.updateGrid();
    this.applyModes();
  }

  setTarget(mesh: Mesh | null) {
    if (this.target) {
      this.targetGroup.remove(this.target.object, this.target.edges);
      this.target.object.geometry.disposeBoundsTree();
      this.target.object.geometry.dispose();
      this.target.edges.geometry.dispose();
      this.target = null;
    }
    if (mesh) {
      const geometry = flatGeometry(mesh);
      geometry.computeBoundsTree();
      const object = new ThreeMesh(geometry, new MeshLambertMaterial({ color: new Color(...TARGET_COLOR), side: DoubleSide }));
      const edges = new LineSegments(new EdgesGeometry(geometry, CREASE_DEG), new LineBasicMaterial({ color: 0x7a3d0c, transparent: true, opacity: 0.5 }));
      this.target = { mesh, object, edges };
      this.targetGroup.add(object, edges);
    }
    this.updateGrid();
    this.applyModes();
  }

  setFields(fields: { target?: DeviationField; model?: DeviationField } | null, tolerance: number) {
    this.fields = fields;
    for (const f of [this.modelField, this.targetField]) {
      if (!f) continue;
      f.parent?.remove(f);
      f.geometry.dispose();
    }
    this.modelField = fields?.model ? fieldMesh(fields.model, tolerance) : null;
    this.targetField = fields?.target ? fieldMesh(fields.target, tolerance) : null;
    if (this.modelField) this.modelGroup.add(this.modelField);
    if (this.targetField) this.targetGroup.add(this.targetField);
    this.applyModes();
  }

  setModes(model: ModelMode, target: TargetMode) {
    this.modelMode = model;
    this.targetMode = target;
    this.recolorModel();
    this.applyModes();
  }

  /** Cut everything away in front of the section plane and draw the cut outlines: target orange, model blue. */
  setSection(result: { target: Section | null; model: Section | null } | null) {
    for (const l of this.sectionLines) {
      this.scene.remove(l);
      l.geometry.dispose();
    }
    this.sectionLines = [];
    const frame = result?.target?.frame ?? result?.model?.frame;
    if (!result || !frame) {
      this.clipPlane = null;
      this.applyModes();
      return;
    }
    const n = new Vector3(...frame.normal);
    const o = new Vector3(...frame.origin);
    // Keep the side the normal points away from: n·p <= n·o.
    this.clipPlane = new Plane(n.clone().negate(), n.dot(o));
    const style = getComputedStyle(this.host);
    const draw = (section: Section | null, color: string) => {
      if (!section) return;
      const pts: number[] = [];
      const at = ([a, b]: [number, number]) => [0, 1, 2].map((k) => frame.origin[k] + a * frame.u[k] + b * frame.v[k]);
      for (const loop of section.loops) {
        const count = loop.closed ? loop.points.length : loop.points.length - 1;
        for (let i = 0; i < count; i++) pts.push(...at(loop.points[i]), ...at(loop.points[(i + 1) % loop.points.length]));
      }
      const g = new BufferGeometry();
      g.setAttribute("position", new BufferAttribute(new Float32Array(pts), 3));
      const line = new LineSegments(g, new LineBasicMaterial({ color: new Color(color), depthTest: false, transparent: true }));
      line.renderOrder = 10;
      this.scene.add(line);
      this.sectionLines.push(line);
    };
    draw(result.target, style.getPropertyValue("--target").trim() || "#e8822e");
    draw(result.model, style.getPropertyValue("--layout-blue").trim() || "#2c54c8");
    this.applyModes();
  }

  /** In note mode a click starts a note instead of selecting, and the pointer snaps to edges and corners. */
  setNoteMode(on: boolean) {
    this.noteMode = on;
    this.renderer.domElement.classList.toggle("is-noting", on);
    if (!on) this.showHover(null);
  }

  /** The colour a click in note mode would pin in: that of the note it would start or add to. */
  setHoverColor(color: string) {
    if (color === this.hoverColor) return;
    this.hoverColor = color;
    const shown = this.hoverLit;
    this.showHover(null);
    if (shown) this.requestFrame();
  }

  /** What to keep lit: the places of the note being written, or of the open one. */
  setMarks(marks: Mark[]) {
    this.marks = marks;
    this.refreshMarks();
  }

  /** The edges and corners to snap to in note mode (none for a mesh without clean edges). */
  setSnap(snap: { model: SnapData | null; target: SnapData | null } | null) {
    const index = (data: SnapData | null | undefined) => {
      if (!data?.crisp) return null;
      const boxes = new Float32Array(data.edges.length * 6);
      data.edges.forEach((e, i) => {
        const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
        for (let k = 0; k < e.points.length; k += 3) for (let d = 0; d < 3; d++) {
          b[d] = Math.min(b[d], e.points[k + d]);
          b[3 + d] = Math.max(b[3 + d], e.points[k + d]);
        }
        boxes.set(b, 6 * i);
      });
      // The triangles of each face, grouped face by face.
      let faceStart: Int32Array | null = null, faceTris: Int32Array | null = null;
      if (data.faceOf) {
        let faces = 0;
        for (const f of data.faceOf) faces = Math.max(faces, f + 1);
        faceStart = new Int32Array(faces + 1);
        for (const f of data.faceOf) faceStart[f + 1]++;
        for (let f = 0; f < faces; f++) faceStart[f + 1] += faceStart[f];
        const fill = faceStart.slice(0, faces);
        faceTris = new Int32Array(data.faceOf.length);
        data.faceOf.forEach((f, t) => (faceTris![fill[f]++] = t));
      }
      return { data, boxes, faceStart, faceTris };
    };
    this.snapData = { model: index(snap?.model), target: index(snap?.target) };
    this.showHover(null);
    this.refreshMarks();
  }

  /** Points to follow on screen (note pins); their places come back through onPins after every frame. */
  setPins(pins: { key: string; at: [number, number, number] }[]) {
    this.pins = pins.map((p) => ({ key: p.key, at: new Vector3(...p.at) }));
    this.pinsSent = "";
    this.requestFrame();
  }

  /** Tags to emphasise (selection, or what the editor cursor sits in); everything else is dimmed. */
  setEmphasis(tags: number[]) {
    const next = new Set(tags);
    if (next.size === this.emphasis.size && [...next].every((t) => this.emphasis.has(t))) return;
    this.emphasis = next;
    this.recolorModel();
  }

  setView(name: ViewName) {
    const box = this.contentBox();
    const center = box.getCenter(new Vector3());
    const radius = box.getSize(new Vector3()).length() / 2 || 50;
    const dir = new Vector3(...VIEWS[name]).normalize();
    const dist = (radius / Math.sin(this.halfFov())) * 1.1;
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this.controls.target.copy(center);
    this.camera.near = dist / 100;
    this.camera.far = dist * 100;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.requestFrame();
  }

  frameBox(min: [number, number, number], max: [number, number, number]) {
    const box = new Box3(new Vector3(...min), new Vector3(...max));
    const center = box.getCenter(new Vector3());
    const radius = Math.max(box.getSize(new Vector3()).length() / 2, 2);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    const dist = (radius / Math.sin(this.halfFov())) * 1.1;
    this.controls.target.copy(center);
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this.camera.near = dist / 100;
    this.camera.far = dist * 100;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.framed = true;
    this.requestFrame();
  }

  /** Half of the narrower field of view: a tall, narrow viewport is limited by its width. */
  private halfFov(): number {
    const v = (this.camera.fov * Math.PI) / 360;
    return Math.min(v, Math.atan(Math.tan(v) * this.camera.aspect));
  }

  frameAll() {
    const box = this.contentBox();
    if (box.isEmpty()) return;
    this.frameBox(box.min.toArray() as [number, number, number], box.max.toArray() as [number, number, number]);
  }

  private contentBox(): Box3 {
    const box = new Box3();
    if (this.model) box.expandByObject(this.model.object);
    if (this.target) box.expandByObject(this.target.object);
    return box;
  }

  private recolorModel() {
    if (!this.model) return;
    const { tags, object } = this.model;
    const colors = object.geometry.getAttribute("color") as BufferAttribute;
    const emphasise = this.emphasis.size > 0;
    for (let f = 0; f < tags.length; f++) {
      const tag = tags[f];
      let c: RGB = this.modelMode === "source" ? tagColor(tag) : MODEL_COLOR;
      if (emphasise) {
        if (this.emphasis.has(tag)) c = this.modelMode === "source" ? c : [0.17, 0.33, 0.78];
        else c = [c[0] * 0.25 + 0.68, c[1] * 0.25 + 0.69, c[2] * 0.25 + 0.71];
      }
      for (let k = 0; k < 3; k++) colors.setXYZ(3 * f + k, c[0], c[1], c[2]);
    }
    colors.needsUpdate = true;
    this.requestFrame();
  }

  private applyModes() {
    const modelDev = this.modelMode === "deviation" && !!this.modelField;
    const tm = this.targetMode;
    const targetDev = tm === "deviation" && !!this.targetField;
    if (this.model) {
      // While the target carries the map, the model is a faint veil over it: two surfaces in the same place would z-fight.
      const veiled = targetDev && !modelDev;
      const mat = this.model.object.material as MeshStandardMaterial;
      this.model.object.visible = !modelDev;
      mat.transparent = veiled;
      mat.opacity = veiled ? 0.16 : 1;
      mat.depthWrite = !veiled;
      mat.needsUpdate = true;
      this.model.object.renderOrder = veiled ? 2 : 0;
      this.model.edges.visible = !veiled;
    }
    if (this.modelField) this.modelField.visible = modelDev;

    if (this.target) {
      const mat = this.target.object.material as MeshLambertMaterial;
      this.target.object.visible = tm === "ghost" || tm === "solid" || (tm === "deviation" && !this.targetField);
      mat.transparent = tm === "ghost";
      mat.opacity = tm === "ghost" ? 0.3 : 1;
      mat.depthWrite = tm !== "ghost";
      mat.needsUpdate = true;
      this.target.edges.visible = tm !== "hidden" && tm !== "ghost";
      // A ghost draws after the model so it reads as a veil over it.
      this.target.object.renderOrder = tm === "ghost" ? 2 : 0;
    }
    if (this.targetField) this.targetField.visible = targetDev;
    const planes = this.clipPlane ? [this.clipPlane] : [];
    const objects = [this.model?.object, this.model?.edges, this.target?.object, this.target?.edges, this.modelField, this.targetField];
    for (const o of objects) {
      if (!o) continue;
      const mat = o.material as Material;
      mat.clippingPlanes = planes;
      mat.needsUpdate = true;
    }
    this.requestFrame();
  }

  /** The pointer on the canvas, in CSS pixels from its top left. */
  private canvasPoint(e: PointerEvent): { x: number; y: number } {
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private pointer(e: PointerEvent): Vector2 {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  private intersect(e: PointerEvent): { hit: Intersection; on: "model" | "target"; field?: DeviationField } | null {
    this.raycaster.setFromCamera(this.pointer(e), this.camera);
    this.raycaster.firstHitOnly = true;
    const candidates: { obj: ThreeMesh; on: "model" | "target"; field?: DeviationField }[] = [];
    if (this.modelField?.visible) candidates.push({ obj: this.modelField, on: "model", field: this.fields?.model });
    else if (this.model?.object.visible) candidates.push({ obj: this.model.object, on: "model" });
    if (this.targetField?.visible) candidates.push({ obj: this.targetField, on: "target", field: this.fields?.target });
    else if (this.target?.object.visible && this.targetMode === "solid") candidates.push({ obj: this.target.object, on: "target" });
    let best: { hit: Intersection; on: "model" | "target"; field?: DeviationField } | null = null;
    for (const c of candidates) {
      const [hit] = this.raycaster.intersectObject(c.obj, false);
      if (hit && (!best || hit.distance < best.hit.distance)) best = { hit, on: c.on, field: c.field };
    }
    return best;
  }

  /** Source tag of the model triangle under a hit (non-indexed geometry: vertex 3t..3t+2 belong to triangle t). */
  private tagOf(hit: Intersection, on: "model" | "target", field?: DeviationField): number | undefined {
    if (on !== "model" || !this.model || !hit.face) return undefined;
    const tri = field ? field.sourceTri[Math.floor(hit.faceIndex ?? 0)] : Math.floor(hit.face.a / 3);
    return this.model.tags[tri];
  }

  /** The corner, else the edge, within a few pixels of the pointer on screen, and in sight: nearer in 3D than a generous radius round where the pointer meets the surface (so only what is near the surface under it is looked at), and not hidden behind the mesh itself. Measured on screen, a face seen at a slant snaps as readily as one seen square on. */
  private snapAt(hit: NoteHit, pointer: { x: number; y: number }): Snap | null {
    const index = this.snapData[hit.on];
    if (!index) return null;
    const p = hit.point;
    const cam = this.camera.position;
    const el = this.renderer.domElement;
    const w = el.clientWidth, h = el.clientHeight;
    const depth = Math.hypot(p[0] - cam.x, p[1] - cam.y, p[2] - cam.z);
    const perPixel = (2 * depth * Math.tan((this.camera.fov * Math.PI) / 360)) / Math.max(1, h);
    const v = new Vector3();
    const screen = (x: number, y: number, z: number) => {
      v.set(x, y, z).project(this.camera);
      return { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h, front: v.z < 1 };
    };
    const near3 = (q: ArrayLike<number>, o: number, px: number) => Math.hypot(q[o] - p[0], q[o + 1] - p[1], q[o + 2] - p[2]) <= 8 * px * perPixel;
    const candidates: Snap[] = [];
    index.data.corners.forEach((corner, i) => {
      if (!near3(corner.point, 0, SNAP_CORNER_PX)) return;
      const s = screen(...corner.point);
      const d = Math.hypot(s.x - pointer.x, s.y - pointer.y);
      if (s.front && d <= SNAP_CORNER_PX) candidates.push({ kind: "corner", on: hit.on, index: i, point: corner.point, distance: d });
    });
    if (candidates.length === 0) {
      const reach = 8 * SNAP_EDGE_PX * perPixel;
      index.data.edges.forEach((edge, i) => {
        const b = index.boxes.subarray(6 * i, 6 * i + 6);
        if (p[0] < b[0] - reach || p[1] < b[1] - reach || p[2] < b[2] - reach || p[0] > b[3] + reach || p[1] > b[4] + reach || p[2] > b[5] + reach) return;
        const pts = edge.points;
        for (let k = 0; k + 5 < pts.length; k += 3) {
          const a = screen(pts[k], pts[k + 1], pts[k + 2]);
          const c = screen(pts[k + 3], pts[k + 4], pts[k + 5]);
          if (!a.front || !c.front) continue;
          const dx = c.x - a.x, dy = c.y - a.y;
          const len2 = dx * dx + dy * dy;
          const t = len2 > 0 ? Math.max(0, Math.min(1, ((pointer.x - a.x) * dx + (pointer.y - a.y) * dy) / len2)) : 0;
          const d = Math.hypot(a.x + dx * t - pointer.x, a.y + dy * t - pointer.y);
          if (d > SNAP_EDGE_PX) continue;
          const q: [number, number, number] = [0, 1, 2].map((j) => pts[k + j] + (pts[k + 3 + j] - pts[k + j]) * t) as [number, number, number];
          if (near3(q, 0, SNAP_EDGE_PX)) candidates.push({ kind: "edge", on: hit.on, index: i, point: q, distance: d });
        }
      });
    }
    candidates.sort((x, y) => x.distance - y.distance);
    return candidates.find((c) => this.inSight(c.point, hit.on)) ?? null;
  }

  /** Whether a point on the model (or the target) is not hidden behind that mesh itself. */
  private inSight(point: [number, number, number], on: "model" | "target"): boolean {
    const mesh = on === "model" ? (this.modelField?.visible ? this.modelField : this.model?.object) : this.targetField?.visible ? this.targetField : this.target?.object;
    if (!mesh) return true;
    const to = new Vector3(...point).sub(this.camera.position);
    const dist = to.length();
    this.raycaster.set(this.camera.position, to.normalize());
    this.raycaster.firstHitOnly = true;
    const [first] = this.raycaster.intersectObject(mesh, false);
    return !first || first.distance >= dist - Math.max(0.05, dist * 2e-3);
  }

  /** Light up what a click would pin to (null: nothing), faintly, in the colour of the note it would be part of. */
  private showHover(lit: Lit | null) {
    const key = lit ? `${lit.on}:${lit.kind}:${lit.index}:${this.hoverColor}` : null;
    if (key === (this.hoverLit?.key ?? null)) return;
    if (this.hoverLit) {
      this.scene.remove(this.hoverLit.object);
      disposeLit(this.hoverLit.object);
      this.hoverLit = null;
    }
    const object = lit && this.litObject(lit, this.hoverColor, false);
    if (object && key) {
      this.hoverLit = { key, object };
      this.scene.add(object);
    }
    this.requestFrame();
  }

  /** Rebuild the marks: each place's face, edge or corner, found from its point (and its triangle, for a face clicked). */
  private refreshMarks() {
    for (const o of [...this.marksGroup.children]) {
      this.marksGroup.remove(o);
      disposeLit(o);
    }
    for (const m of this.marks) {
      const lit = this.litFor(m);
      const object = lit && this.litObject(lit, m.color, true);
      if (object) this.marksGroup.add(object);
    }
    this.requestFrame();
  }

  private litFor(m: Mark): Lit | null {
    const index = this.snapData[m.on];
    if (!index) return null;
    const p = m.point;
    if (m.element === "face") {
      const tri = m.tri ?? this.triangleAt(m.on, p);
      const face = tri >= 0 && index.data.faceOf ? index.data.faceOf[tri] : -1;
      return face >= 0 ? { on: m.on, kind: "face", index: face } : null;
    }
    // The place is on its edge or corner (it was snapped there): the one that passes through its point.
    const near = (q: ArrayLike<number>, o = 0) => Math.hypot(q[o] - p[0], q[o + 1] - p[1], q[o + 2] - p[2]);
    const tolerance = 0.05;
    if (m.element === "corner") {
      let best = -1, bestD = tolerance;
      index.data.corners.forEach((c, i) => {
        const d = near(c.point);
        if (d <= bestD) [best, bestD] = [i, d];
      });
      return best >= 0 ? { on: m.on, kind: "corner", index: best } : null;
    }
    let best = -1, bestD = tolerance;
    index.data.edges.forEach((e, i) => {
      const pts = e.points;
      for (let k = 0; k + 5 < pts.length; k += 3) {
        const ab = [pts[k + 3] - pts[k], pts[k + 4] - pts[k + 1], pts[k + 5] - pts[k + 2]];
        const len2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
        const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - pts[k]) * ab[0] + (p[1] - pts[k + 1]) * ab[1] + (p[2] - pts[k + 2]) * ab[2]) / len2)) : 0;
        const d = near([pts[k] + ab[0] * t, pts[k + 1] + ab[1] * t, pts[k + 2] + ab[2] * t]);
        if (d <= bestD) [best, bestD] = [i, d];
      }
    });
    return best >= 0 ? { on: m.on, kind: "edge", index: best } : null;
  }

  /** The triangle of the model (or the target) nearest a point, as the store numbers them. */
  private triangleAt(on: "model" | "target", p: [number, number, number]): number {
    const object = on === "model" ? this.model?.object : this.target?.object;
    // computeBoundsTree builds a MeshBVH; the geometry's field is typed more loosely.
    const bvh = object?.geometry.boundsTree as MeshBVH | undefined;
    const hit = bvh?.closestPointToPoint(new Vector3(...p));
    if (!object || !hit) return -1;
    // The tree reorders an index of its own over the three-vertices-per-triangle geometry.
    const index = object.geometry.index;
    return Math.floor((index ? index.getX(3 * hit.faceIndex) : 3 * hit.faceIndex) / 3);
  }

  /** A face as a tint over its triangles, an edge as a thick line, a corner as a dot; `strong` for what a note is on, faint for what a click would pin to. */
  private litObject(lit: Lit, color: string, strong: boolean): Object3D | null {
    const index = this.snapData[lit.on];
    if (!index) return null;
    const el = this.renderer.domElement;
    if (lit.kind === "face") {
      const source = (lit.on === "model" ? this.model?.object : this.target?.object)?.geometry.getAttribute("position");
      if (!source || !index.faceStart || !index.faceTris) return null;
      const from = index.faceStart[lit.index], to = index.faceStart[lit.index + 1];
      const src = source.array as Float32Array;
      const pos = new Float32Array((to - from) * 9);
      for (let i = from, o = 0; i < to; i++, o += 9) pos.set(src.subarray(9 * index.faceTris[i], 9 * index.faceTris[i] + 9), o);
      const geometry = new BufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(pos, 3));
      // Drawn just in front of the surface it covers, and hidden where the part is in front of it.
      const mesh = new ThreeMesh(geometry, new MeshBasicMaterial({ color, transparent: true, opacity: strong ? 0.5 : 0.35, side: DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }));
      mesh.renderOrder = strong ? 16 : 15;
      return mesh;
    }
    if (lit.kind === "edge") {
      const pts = index.data.edges[lit.index].points;
      const pairs = new Float32Array(Math.max(0, pts.length / 3 - 1) * 6);
      for (let k = 0, o = 0; k + 5 < pts.length; k += 3, o += 6) pairs.set(pts.subarray(k, k + 6), o);
      // A coloured line in a dark casing, like a corner's dot in its rim: on a small feature a face's tint can look like a strip, a cased line can't.
      const group = new Group();
      const widths: [string, number, number][] = [["#1d232b", strong ? 8 : 6.5, 0], [color, strong ? 5 : 3.5, 1]];
      for (const [c, linewidth, layer] of widths) {
        const geometry = new LineSegmentsGeometry();
        geometry.setPositions(pairs);
        const material = new LineMaterial({ color: c, linewidth, depthTest: false, transparent: true, opacity: strong ? 1 : 0.9 });
        material.resolution.set(el.clientWidth, el.clientHeight);
        const line = new LineSegments2(geometry, material);
        line.renderOrder = (strong ? 21 : 20) + layer * 0.5;
        group.add(line);
      }
      return group;
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(Float32Array.from(index.data.corners[lit.index].point), 3));
    const key = `${color}:${strong}`;
    let material = this.dotMaterials.get(key);
    if (!material) this.dotMaterials.set(key, (material = snapDotMaterial(color, strong ? 18 : 14)));
    const dot = new Points(geometry, material);
    dot.renderOrder = strong ? 23 : 22;
    return dot;
  }

  /** Where a click in note mode lands: on the model, unless Alt is held or the ray misses it, else on the target however it is drawn (a ghost too). */
  private noteHit(e: PointerEvent): NoteHit | null {
    this.raycaster.setFromCamera(this.pointer(e), this.camera);
    this.raycaster.firstHitOnly = true;
    const hitOn = (obj: ThreeMesh | null | undefined, field?: DeviationField) => {
      if (!obj) return null;
      const [hit] = this.raycaster.intersectObject(obj, false);
      if (!hit?.face) return null;
      return { tri: field ? field.sourceTri[Math.floor(hit.faceIndex ?? 0)] : Math.floor(hit.face.a / 3), point: hit.point.toArray() as [number, number, number] };
    };
    if (!e.altKey && this.model) {
      const onModel = this.modelField?.visible ? hitOn(this.modelField, this.fields?.model) : this.model.object.visible ? hitOn(this.model.object) : null;
      if (onModel) return { on: "model", ...onModel, tag: this.model.tags[onModel.tri] };
    }
    if (this.target && this.targetMode !== "hidden") {
      const onTarget = this.targetField?.visible ? hitOn(this.targetField, this.fields?.target) : hitOn(this.target.object);
      if (onTarget) return { on: "target", ...onTarget };
    }
    return null;
  }

  /** Project the pins and tell which are behind a solid surface; sent only when something moved. */
  private emitPins() {
    if (this.pins.length === 0 && this.pinsSent === "[]") return;
    const el = this.renderer.domElement;
    const w = el.clientWidth, h = el.clientHeight;
    const occluders = [
      this.model?.object.visible && !(this.model.object.material as Material).transparent ? this.model.object : null,
      this.modelField?.visible ? this.modelField : null,
      this.target?.object.visible && this.targetMode === "solid" ? this.target.object : null,
      this.targetField?.visible ? this.targetField : null,
    ].filter((o): o is ThreeMesh => !!o);
    this.raycaster.firstHitOnly = true;
    const out: PinScreen[] = this.pins.map(({ key, at }) => {
      const v = at.clone().project(this.camera);
      const toPin = at.clone().sub(this.camera.position);
      const dist = toPin.length();
      this.raycaster.set(this.camera.position, toPin.normalize());
      const slack = Math.max(0.05, dist * 1e-3);
      const hidden = v.z > 1 || occluders.some((o) => {
        const [hit] = this.raycaster.intersectObject(o, false);
        return !!hit && hit.distance < dist - slack;
      });
      return { key, x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h, hidden };
    });
    const sent = JSON.stringify(out.map((p) => [p.key, Math.round(p.x), Math.round(p.y), p.hidden]));
    if (sent === this.pinsSent) return;
    this.pinsSent = sent;
    this.cb.onPins(out);
  }

  private pick(e: PointerEvent) {
    if (this.noteMode) return this.cb.onNotePick(this.snapped(this.noteHit(e), e), e.shiftKey);
    const found = this.intersect(e);
    if (!found) return this.cb.onPick(null);
    const tag = this.tagOf(found.hit, found.on, found.field);
    this.cb.onPick(tag ?? null);
  }

  /** A note-mode hit moved onto the edge or corner it snaps to, described, and tagged with its smallest face's code (the feature: the hole, not the plate around it). */
  private snapped(hit: NoteHit | null, e: PointerEvent): NoteHit | null {
    const snap = hit && this.snapAt(hit, this.canvasPoint(e));
    const data = snap && this.snapData[snap.on]?.data;
    if (!hit || !snap || !data) return hit;
    const part = snap.kind === "edge" ? data.edges[snap.index] : data.corners[snap.index];
    let side = -1;
    part.tags.forEach((t, i) => {
      if (t && (side < 0 || part.areas[i] < part.areas[side])) side = i;
    });
    return { ...hit, element: snap.kind, point: snap.point, tag: side >= 0 ? part.tags[side] : undefined, summary: part.summary, faces: [...part.faces] };
  }

  private hover(e: PointerEvent) {
    if (e.buttons) return;
    if (this.noteMode) return this.noteHover(e);
    const found = this.intersect(e);
    if (!found) return this.cb.onHover(null);
    const r = this.renderer.domElement.getBoundingClientRect();
    const info: HoverInfo = { x: e.clientX - r.left, y: e.clientY - r.top, on: found.on };
    const tag = this.tagOf(found.hit, found.on, found.field);
    if (tag) info.tag = tag;
    if (found.field && found.hit.face) {
      const { a, b, c } = found.hit.face;
      const p = found.hit.point;
      const pos = found.field.positions;
      // Nearest corner's value: crisp enough for a readout.
      let best = a, bestD = Infinity;
      for (const i of [a, b, c]) {
        const d = (pos[3 * i] - p.x) ** 2 + (pos[3 * i + 1] - p.y) ** 2 + (pos[3 * i + 2] - p.z) ** 2;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      info.deviation = found.field.values[best];
    }
    this.cb.onHover(info);
  }

  /** Hover in note mode: what a click would pin to, with the edge or corner it snaps to shown. */
  private noteHover(e: PointerEvent) {
    const hit = this.noteHit(e);
    const snap = hit && this.snapAt(hit, this.canvasPoint(e));
    const face = hit && !snap ? this.snapData[hit.on]?.data.faceOf?.[hit.tri] : undefined;
    this.showHover(snap ? { on: snap.on, kind: snap.kind, index: snap.index } : hit && face !== undefined ? { on: hit.on, kind: "face", index: face } : null);
    if (!hit) return this.cb.onHover(null);
    const r = this.renderer.domElement.getBoundingClientRect();
    const info: HoverInfo = { x: e.clientX - r.left, y: e.clientY - r.top, on: hit.on, ...(hit.tag ? { tag: hit.tag } : {}), ...(e.shiftKey ? { adding: true } : {}) };
    const data = snap && this.snapData[snap.on]?.data;
    if (snap && data) {
      const part = snap.kind === "edge" ? data.edges[snap.index] : data.corners[snap.index];
      info.snap = { kind: snap.kind, summary: part.summary, tags: [...new Set(part.tags.filter(Boolean))] };
    }
    this.cb.onHover(info);
  }

  updateGrid() {
    const box = this.contentBox();
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.geometry.dispose();
    }
    const size = box.isEmpty() ? 100 : Math.max(20, Math.ceil(Math.max(box.max.x - box.min.x, box.max.y - box.min.y) * 1.6 / 10) * 10);
    const style = getComputedStyle(this.host);
    this.grid = new GridHelper(size, size / (size > 200 ? 10 : 5), new Color(style.getPropertyValue("--grid-major").trim() || "#9aa3ad"), new Color(style.getPropertyValue("--grid-minor").trim() || "#cfd5db"));
    this.grid.rotation.x = Math.PI / 2;
    const zFloor = box.isEmpty() ? 0 : Math.min(0, box.min.z);
    this.grid.position.set(0, 0, zFloor - 0.01);
    (this.grid.material as LineBasicMaterial).transparent = true;
    (this.grid.material as LineBasicMaterial).opacity = 0.7;
    this.scene.add(this.grid);
    this.requestFrame();
  }

  private fitRenderer() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    // Fat lines are drawn in pixels: they need the canvas size.
    for (const root of [this.hoverLit?.object, this.marksGroup]) root?.traverse((o) => o instanceof LineSegments2 && o.material.resolution.set(w, h));
    this.requestFrame();
  }

  requestFrame() {
    if (this.frameRequested) return;
    this.frameRequested = true;
    requestAnimationFrame(() => {
      this.frameRequested = false;
      this.renderer.render(this.scene, this.camera);
      this.emitPins();
    });
  }
}

/** Non-indexed copy (three vertices per triangle) so every face can carry its own colour and a flat normal. */
function flatGeometry(mesh: Mesh): BufferGeometry {
  const t = mesh.indices;
  const p = mesh.positions;
  const pos = new Float32Array(t.length * 3);
  for (let i = 0; i < t.length; i++) {
    pos[3 * i] = p[3 * t[i]];
    pos[3 * i + 1] = p[3 * t[i] + 1];
    pos[3 * i + 2] = p[3 * t[i] + 2];
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(pos, 3));
  g.setAttribute("color", new BufferAttribute(new Float32Array(pos.length).fill(0.8), 3));
  g.computeVertexNormals();
  return g;
}

function fieldMesh(field: DeviationField, tolerance: number): ThreeMesh {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(field.positions, 3));
  g.setIndex(new BufferAttribute(field.indices, 1));
  const colors = new Float32Array(field.values.length * 3);
  for (let i = 0; i < field.values.length; i++) colors.set(deviationColor(field.values[i], tolerance, tolerance * 5), 3 * i);
  g.setAttribute("color", new BufferAttribute(colors, 3));
  g.computeVertexNormals();
  // Indirect: the index array is the field's own, and faceIndex must keep matching field.sourceTri.
  g.computeBoundsTree({ indirect: true });
  const m = new ThreeMesh(g, new MeshLambertMaterial({ vertexColors: true, flatShading: true, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
  m.visible = false;
  return m;
}

/** A round dot, the same few pixels however far away, drawn over everything: a corner. */
function snapDotMaterial(color: string, size: number): PointsMaterial {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 32;
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#1d232b";
  g.beginPath();
  g.arc(16, 16, 15, 0, 2 * Math.PI);
  g.fill();
  g.fillStyle = color;
  g.beginPath();
  g.arc(16, 16, 11, 0, 2 * Math.PI);
  g.fill();
  return new PointsMaterial({ size, sizeAttenuation: false, map: new CanvasTexture(canvas), transparent: true, alphaTest: 0.5, depthTest: false });
}

/** Free what a highlight holds (a dot's material is shared and kept). */
function disposeLit(object: Object3D): void {
  object.traverse((o) => {
    if (o instanceof LineSegments2) {
      o.geometry.dispose();
      o.material.dispose();
    } else if (o instanceof ThreeMesh) {
      o.geometry.dispose();
      (o.material as Material).dispose();
    } else if (o instanceof Points) {
      o.geometry.dispose();
    }
  });
}
