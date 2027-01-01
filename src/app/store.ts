// App state. Geometry (typed arrays) lives here too; components read it through selectors and the scene controller diffs what it draws.

import { create } from "zustand";
import type { Mesh } from "@/core/mesh/mesh";
import type { RenderOutput, CustomizerParam, ParamValue } from "@/engine/pipeline";
import type { CompareResult } from "@/core/analysis/compare";
import type { VolumeDifference } from "@/core/analysis/volume";
import type { DeviationField } from "@/core/analysis/field";
import type { Section } from "@/core/analysis/section";
import type { CatalogSession } from "@/core/catalog/client";
import type { Note, NoteProblem } from "@/core/scad/notes";
import type { PlacedNote } from "@/core/analysis/place-notes";
import type { SnapData } from "./analysis.worker";

export type EngineKind = "wasm" | "native";
export type ModelMode = "source" | "plain" | "deviation";
export type TargetMode = "ghost" | "solid" | "deviation" | "hidden";
export type ViewName = "iso" | "top" | "front" | "right" | "back" | "left" | "bottom";

export interface TargetInfo {
  triangles: number;
  size: [number, number, number];
  closed: boolean;
}

export interface Target {
  name: string;
  mesh: Mesh;
  info: TargetInfo;
}

export interface Comparison {
  result: CompareResult;
  volume: VolumeDifference | null;
  /** The render this comparison belongs to. */
  renderSeq: number;
}

/** A connection to the catalog that launched ScadDesigner (print-vault's apps): where "Save to catalog" goes. Null when it wasn't opened from one. */
export interface CatalogState {
  session: CatalogSession | null;
  status: "connecting" | "ready" | "saving" | "error" | "expired";
  message: string | null;
  /** When the last save to the catalog went through. */
  savedAt: number | null;
  /** The save dialog (title, and which kind of save) is open. */
  dialog: boolean;
}

/** The notes in the code (// @note …), as the last render placed them. */
export interface NotesState {
  /** Read from the rendered sources, in source order. */
  list: Note[];
  /** Where each one stands on the render, in the same order. */
  placed: PlacedNote[];
  problems: NoteProblem[];
  renderSeq: number;
  /** The number the next new note gets (for the colour note mode shows before the click). */
  nextId: number;
}

/** One place of a note being written: where the click landed, what it is on, and the code that made it. */
export interface DraftLocation {
  /** A face, or the edge or corner the click snapped to. */
  element: "face" | "edge" | "corner";
  point: [number, number, number];
  tri: number;
  /** Source tag of the model face clicked (for an edge or corner: of its smallest face). */
  tag: number | null;
  /** The face, once the worker has read it ("hole Ø6.5 × 12, axis Z at (10, 15)"), or the edge or corner. */
  surface: string | null;
  /** For an edge or a corner: the faces that meet there. */
  faces?: string[];
  /** The code that made it (on the model), or the code nearest it (on the target). */
  code: { file: string; line: number; call: string } | null;
}

/** A note being written, until it is pinned or dropped: on the model or the target, at one place or several (Shift-click adds). */
export interface NoteDraft {
  on: "model" | "target";
  locations: DraftLocation[];
  text: string;
  /** The number it will get when pinned, for its colour meanwhile. */
  id: number;
}

/** The connection to the MCP server of an agent on this computer (agent-bridge.ts): its tool calls run in this tab. */
export interface AgentState {
  status: "off" | "connecting" | "connected";
  /** The tool the agent is running now. */
  tool: string | null;
  message: string | null;
  /** The local agent's port. */
  port: number;
  /** The connection panel is open. */
  panel: boolean;
}

export interface State {
  files: Record<string, string>;
  main: string;
  active: string;
  /** The main file is tied to a file on disk (File System Access); edits from outside are picked up. */
  linked: boolean;
  unsaved: boolean;

  engine: EngineKind | null;
  engines: { wasm: string | null; native: string | null; probed: boolean };

  rendering: boolean;
  renderSeq: number;
  render: RenderOutput | null;
  renderError: string | null;
  /** The sources the last render was made from, to tell whether editor offsets still match the trace. */
  renderedFiles: Record<string, string> | null;
  autoRender: boolean;

  target: Target | null;

  tolerance: number;
  comparing: boolean;
  comparison: Comparison | null;
  fields: { target?: DeviationField; model?: DeviationField; renderSeq: number; tolerance: number } | null;

  modelMode: ModelMode;
  targetMode: TargetMode;

  /** Source tags picked in the viewport or a list. */
  selected: number[];
  /** Source tags under the editor's cursor. */
  cursorTags: number[];
  /** Ask the viewport to frame a region. */
  focus: { min: [number, number, number]; max: [number, number, number]; seq: number } | null;
  view: { name: ViewName; seq: number } | null;
  /** Ask the editor to reveal and select a range. */
  reveal: { file: string; from: number; to: number; seq: number } | null;

  params: CustomizerParam[];
  paramValues: Record<string, ParamValue>;

  /** A cut through target and model, perpendicular to an axis. */
  section: { axis: "x" | "y" | "z"; at: number } | null;
  sectionResult: { target: Section | null; model: Section | null } | null;

  catalog: CatalogState | null;
  agent: AgentState;

  notes: NotesState | null;
  /** The next click on the part starts a note. */
  noteMode: boolean;
  draft: NoteDraft | null;
  /** The note whose card is open, by the number on its pin. */
  openNote: number | null;
  /** Why the last change to the notes did not go through. */
  notesMessage: string | null;
  /** The edges and corners note mode snaps to, for the current render and target. */
  snap: { model: SnapData | null; target: SnapData | null } | null;
}

const STORAGE_KEY = "scad-designer:project";

export const STARTER = `// Recreate the target here. Ctrl/Cmd+Enter renders.
// Click a face in the viewport to jump to the code that made it.

width = 40;  // [10:100]
depth = 20;  // [10:60]
plate = 5;

module hole(x, y, d = 6) {
  translate([x, y, -1]) cylinder(d = d, h = plate + 2, $fn = 48);
}

difference() {
  cube([width, depth, plate]);
  hole(10, depth / 2);
  hole(width - 10, depth / 2);
}

// The upright wall
translate([0, 0, plate]) cube([5, depth, 15]);
`;

function restore(): Pick<State, "files" | "main" | "active" | "tolerance" | "modelMode" | "targetMode" | "autoRender"> {
  const fallback = { files: { "main.scad": STARTER }, main: "main.scad", active: "main.scad", tolerance: 0.1, modelMode: "source" as ModelMode, targetMode: "ghost" as TargetMode, autoRender: true };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const saved = JSON.parse(raw);
    if (!saved?.files?.[saved.main]) return fallback;
    return { ...fallback, ...saved, active: saved.main };
  } catch {
    return fallback;
  }
}

export const useApp = create<State>(() => ({
  ...restore(),
  linked: false,
  unsaved: false,
  engine: null,
  engines: { wasm: null, native: null, probed: false },
  rendering: false,
  renderSeq: 0,
  render: null,
  renderError: null,
  renderedFiles: null,
  target: null,
  comparing: false,
  comparison: null,
  fields: null,
  selected: [],
  cursorTags: [],
  focus: null,
  view: null,
  reveal: null,
  params: [],
  paramValues: {},
  section: null,
  sectionResult: null,
  catalog: null,
  agent: { status: "off", tool: null, message: null, port: 7318, panel: false },
  notes: null,
  noteMode: false,
  draft: null,
  openNote: null,
  notesMessage: null,
  snap: null,
}));

// Keep the work across reloads (per browser; a convenience, not storage).
useApp.subscribe((s, prev) => {
  if (s.files === prev.files && s.main === prev.main && s.tolerance === prev.tolerance && s.modelMode === prev.modelMode && s.targetMode === prev.targetMode && s.autoRender === prev.autoRender) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ files: s.files, main: s.main, tolerance: s.tolerance, modelMode: s.modelMode, targetMode: s.targetMode, autoRender: s.autoRender }));
  } catch {
    // Private mode or quota: the session still works.
  }
});

let seq = 0;
export const nextSeq = () => ++seq;
