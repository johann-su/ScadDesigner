// What the UI does: render, compare, open and save files, select. Components call these; state lands in the store.

import { useApp, nextSeq, type EngineKind, type Target } from "./store";
import { analysis, syncModel } from "./analysis-client";
import { WasmEngine } from "@/engine/wasm-engine";
import { HttpEngine, probeHttpEngine } from "@/engine/http-engine";
import { customizerParams, renderProject } from "@/engine/pipeline";
import type { Engine } from "@/engine/types";
import { bounds, boundsSize, openEdgeCount, transformMesh, type Mesh } from "@/core/mesh/mesh";
import { isMeshFile, loadMesh } from "@/core/mesh/load";
import type { CompareResult } from "@/core/analysis/compare";
import type { VolumeDifference } from "@/core/analysis/volume";
import type { DeviationField } from "@/core/analysis/field";
import { axisPlane, sectionMesh } from "@/core/analysis/section";

const appBase = new URL(import.meta.env.BASE_URL, location.href).href;
const nativeBase = (import.meta.env.VITE_RENDER_URL as string | undefined) ?? `${appBase}api`;

const engines: Record<EngineKind, Engine> = {
  wasm: new WasmEngine(appBase),
  native: new HttpEngine(nativeBase),
};

let renderAbort: AbortController | null = null;
let renderTimer: ReturnType<typeof setTimeout> | null = null;
let paramsSource: string | null = null;

const set = useApp.setState;
const get = useApp.getState;

export async function probeEngines(): Promise<void> {
  const [wasm, native] = await Promise.all([
    engines.wasm.info!().then((i) => i.version ?? "unknown").catch(() => null),
    probeHttpEngine(nativeBase).then((i) => i?.version ?? null),
  ]);
  const preferred: EngineKind | null = wasm ? "wasm" : native ? "native" : null;
  set({ engines: { wasm, native, probed: true }, engine: get().engine ?? preferred });
  if (preferred) void renderNow();
}

/** The engine renders use now: the agent's tools render with it too. */
export function currentEngine(): Engine | null {
  const kind = get().engine;
  return kind ? engines[kind] : null;
}

export function setEngine(kind: EngineKind) {
  set({ engine: kind });
  void renderNow();
}

export function scheduleRender(delay = 650) {
  if (!get().autoRender) return;
  if (renderTimer) clearTimeout(renderTimer);
  renderTimer = setTimeout(() => void renderNow(), delay);
}

export async function renderNow(): Promise<void> {
  if (renderTimer) clearTimeout(renderTimer);
  const { engine: kind, files, main, paramValues } = get();
  if (!kind) return;
  renderAbort?.abort();
  const abort = new AbortController();
  renderAbort = abort;
  set({ rendering: true });
  const source = files[main];
  try {
    const output = await renderProject(engines[kind], { files, main }, { parameters: paramValues, signal: abort.signal });
    if (abort.signal.aborted) return;
    const seq = nextSeq();
    set({
      rendering: false,
      render: output,
      renderSeq: seq,
      renderError: null,
      renderedFiles: files,
      ...(output.ok ? {} : { comparison: null, fields: null }),
      selected: [],
    });
    if (output.ok && get().target) await compareNow();
    if (paramsSource !== source) void refreshParams();
  } catch (err) {
    if (abort.signal.aborted) return;
    set({ rendering: false, renderError: (err as Error).message });
  } finally {
    if (renderAbort === abort) renderAbort = null;
  }
}

async function refreshParams() {
  const { engine: kind, files, main } = get();
  if (!kind) return;
  paramsSource = files[main];
  try {
    const params = await customizerParams(engines[kind], { files, main });
    const values = get().paramValues;
    const kept = Object.fromEntries(Object.entries(values).filter(([k]) => params.some((p) => p.name === k)));
    set({ params, paramValues: kept });
  } catch {
    // Parameters are a convenience; a failed export leaves the list as it was.
  }
}

export function setParam(name: string, value: string | number | boolean | number[] | undefined) {
  const values = { ...get().paramValues };
  if (value === undefined) delete values[name];
  else values[name] = value;
  set({ paramValues: values });
  scheduleRender(300);
}

export async function compareNow(): Promise<void> {
  const { target, render, tolerance, renderSeq } = get();
  if (!target || !render?.ok) return;
  set({ comparing: true });
  try {
    await syncModel();
    const { result, volume } = await analysis.call<{ result: CompareResult; volume: VolumeDifference | null }>({ method: "compare", tolerance });
    if (get().renderSeq !== renderSeq) return;
    set({ comparison: { result, volume, renderSeq }, comparing: false });
    if (get().modelMode === "deviation" || get().targetMode === "deviation") await ensureFields();
  } catch (err) {
    set({ comparing: false, renderError: `Compare failed: ${(err as Error).message}` });
  }
}

export async function ensureFields(): Promise<void> {
  const { target, render, tolerance, renderSeq, fields } = get();
  if (!target || !render?.ok) return;
  if (fields && fields.renderSeq === renderSeq && fields.tolerance === tolerance) return;
  await syncModel();
  const f = await analysis.call<{ target: DeviationField; model: DeviationField }>({ method: "fields", tolerance });
  if (get().renderSeq !== renderSeq) return;
  set({ fields: { ...f, renderSeq, tolerance } });
}

export function setTolerance(t: number) {
  if (!(t > 0)) return;
  set({ tolerance: t });
  void compareNow();
}

export function setModelMode(mode: ReturnType<typeof get>["modelMode"]) {
  set({ modelMode: mode });
  if (mode === "deviation") void ensureFields();
}

export function setTargetMode(mode: ReturnType<typeof get>["targetMode"]) {
  set({ targetMode: mode });
  if (mode === "deviation") void ensureFields();
}

function targetFrom(name: string, mesh: Mesh): Target {
  return { name, mesh, info: { triangles: mesh.indices.length / 3, size: boundsSize(bounds(mesh)), closed: openEdgeCount(mesh) === 0 } };
}

export async function openTargetFile(file: File): Promise<void> {
  try {
    const mesh = loadMesh(file.name, new Uint8Array(await file.arrayBuffer()));
    await setTarget(targetFrom(file.name, mesh));
  } catch (err) {
    set({ renderError: `Could not open ${file.name}: ${(err as Error).message}` });
  }
}

async function setTarget(target: Target | null) {
  // The worker first: what the store change sets off (notes on the target are placed again) reaches it after the new target.
  const sent = analysis.call({ method: "setTarget", mesh: target?.mesh ?? null });
  set({ target, comparison: null, fields: null, targetMode: target && get().targetMode === "hidden" ? "ghost" : get().targetMode });
  await sent;
  if (target) {
    const b = bounds(target.mesh);
    set({ focus: { min: b.min, max: b.max, seq: nextSeq() } });
    await compareNow();
  }
}

/** Centre the target on X/Y and stand it on Z=0 — where a part modelled from the origin up will be. */
export async function placeTargetOnBed(): Promise<void> {
  const t = get().target;
  if (!t) return;
  const b = bounds(t.mesh);
  const m = transformMesh(t.mesh, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -(b.min[0] + b.max[0]) / 2, -(b.min[1] + b.max[1]) / 2, -b.min[2], 1]);
  await setTarget(targetFrom(t.name, m));
}

/** Put the target's lowest corner at the origin: for parts modelled from cube([w, d, h]) out. */
export async function placeTargetAtOrigin(): Promise<void> {
  const t = get().target;
  if (!t) return;
  const b = bounds(t.mesh);
  const m = transformMesh(t.mesh, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -b.min[0], -b.min[1], -b.min[2], 1]);
  await setTarget(targetFrom(t.name, m));
}

export function clearTarget() {
  void setTarget(null);
}

/** Show a mesh as the target: one the agent opened. */
export async function showTarget(name: string, mesh: Mesh): Promise<void> {
  await setTarget(targetFrom(name, mesh));
}

/** Put a project in the editor — code the agent wrote, or a file it loaded from disk — unlinked and without rendering. */
export function setProject(files: Record<string, string>, main: string) {
  unlink();
  set({ files, main, active: main, linked: false, unsaved: false, paramValues: {}, params: [] });
  paramsSource = null;
}

export function editFile(path: string, text: string) {
  const files = get().files;
  if (files[path] === text) return;
  set({ files: { ...files, [path]: text }, unsaved: true });
  scheduleRender();
}

/** Select source tags (a click in the viewport or a list); `reveal` also scrolls the editor to the first one. */
export function selectTags(tags: number[], reveal = true) {
  set({ selected: tags });
  const render = get().render;
  const site = tags.length ? render?.tags[tags[0] - 1] : undefined;
  if (reveal && site) set({ active: site.file, reveal: { file: site.file, from: site.start, to: site.end, seq: nextSeq() } });
}

export function setCursorTags(tags: number[]) {
  const cur = get().cursorTags;
  if (cur.length === tags.length && cur.every((t, i) => t === tags[i])) return;
  set({ cursorTags: tags });
}

export function revealLine(file: string, line: number) {
  const src = get().files[file];
  if (src === undefined) return;
  const lines = src.split("\n");
  const from = lines.slice(0, line - 1).reduce((s, l) => s + l.length + 1, 0);
  set({ active: file, reveal: { file, from, to: from + (lines[line - 1]?.length ?? 0), seq: nextSeq() } });
}

export function focusRegion(min: [number, number, number], max: [number, number, number]) {
  set({ focus: { min, max, seq: nextSeq() } });
}

// --- Files ----------------------------------------------------------------

interface FileHandle {
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }>;
}

type PickerWindow = Window & {
  showOpenFilePicker?: (opts: unknown) => Promise<FileHandle[]>;
  showSaveFilePicker?: (opts: unknown) => Promise<FileHandle>;
};

let linkedHandle: FileHandle | null = null;
let linkedModified = 0;
let pollTimer: ReturnType<typeof setInterval> | null = null;

const SCAD_TYPES = [{ description: "OpenSCAD", accept: { "text/plain": [".scad"] } }];

export const canLinkFiles = typeof (window as PickerWindow).showOpenFilePicker === "function";

/** Open a .scad file. Where the browser allows it the file stays linked: saving writes back, and changes made on disk — by you in another editor, or by an agent — are loaded and rendered. */
export async function openScad(): Promise<void> {
  const w = window as PickerWindow;
  if (w.showOpenFilePicker) {
    try {
      const [handle] = await w.showOpenFilePicker({ types: SCAD_TYPES });
      await linkHandle(handle);
    } catch {
      // Cancelled.
    }
    return;
  }
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".scad";
  input.onchange = () => {
    const file = input.files?.[0];
    if (file) void loadScadFile(file);
  };
  input.click();
}

async function linkHandle(handle: FileHandle) {
  const file = await handle.getFile();
  linkedHandle = handle;
  linkedModified = file.lastModified;
  loadSource(file.name, await file.text(), true);
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => void pollLinked(), 1000);
}

async function pollLinked() {
  if (!linkedHandle) return;
  try {
    const file = await linkedHandle.getFile();
    if (file.lastModified === linkedModified) return;
    linkedModified = file.lastModified;
    const text = await file.text();
    const { files, main } = get();
    if (files[main] === text) return;
    set({ files: { ...files, [main]: text }, unsaved: false });
    void renderNow();
  } catch {
    // The file went away or permission was revoked: stop following it.
    unlink();
  }
}

/**
 * Replace a file's text with an edit computed from `expected` (the source the edit's offsets refer to). Refused, with the reason returned, when the file no longer holds that text: in the editor, or — for a linked file — on disk, where an agent may have just written. A linked file is written at once, so the agent sees the change; others are left unsaved like any edit. Renders after.
 */
export async function writeSource(file: string, expected: string, next: string): Promise<string | null> {
  const { files, main } = get();
  if (files[file] !== expected) return "The code changed since the last render. Try again once it has rendered.";
  if (linkedHandle && file === main) {
    try {
      const disk = await (await linkedHandle.getFile()).text();
      if (disk !== expected) return "The file changed on disk. Try again once it has loaded.";
      const writable = await linkedHandle.createWritable();
      await writable.write(next);
      await writable.close();
      linkedModified = (await linkedHandle.getFile()).lastModified;
    } catch (err) {
      return `Could not write ${file}: ${(err as Error).message}`;
    }
    set({ files: { ...get().files, [file]: next }, unsaved: false });
  } else {
    set({ files: { ...files, [file]: next }, unsaved: true });
  }
  void renderNow();
  return null;
}

export function unlink() {
  linkedHandle = null;
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  set({ linked: false });
}

export async function loadScadFile(file: File) {
  unlink();
  loadSource(file.name, await file.text(), false);
}

function loadSource(name: string, text: string, linked: boolean) {
  set({ files: { [name]: text }, main: name, active: name, linked, unsaved: false, paramValues: {}, params: [] });
  paramsSource = null;
  void renderNow();
}

export async function saveScad(): Promise<void> {
  const { files, main } = get();
  const text = files[main];
  if (linkedHandle) {
    const writable = await linkedHandle.createWritable();
    await writable.write(text);
    await writable.close();
    linkedModified = (await linkedHandle.getFile()).lastModified;
    set({ unsaved: false });
    return;
  }
  const w = window as PickerWindow;
  if (w.showSaveFilePicker) {
    try {
      const handle = await w.showSaveFilePicker({ suggestedName: main, types: SCAD_TYPES });
      const writable = await handle.createWritable();
      await writable.write(text);
      await writable.close();
      await linkHandle(handle);
      return;
    } catch {
      return;
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  a.download = main;
  a.click();
  URL.revokeObjectURL(a.href);
  set({ unsaved: false });
}

/** Files dropped anywhere: a .scad becomes the source, a mesh the target. */
export async function dropFiles(list: FileList | File[]) {
  for (const file of Array.from(list)) {
    if (file.name.toLowerCase().endsWith(".scad")) await loadScadFile(file);
    else if (isMeshFile(file.name)) await openTargetFile(file);
  }
}

/** The bundled example: a bracket to recreate, rendered from code you can't see. */
export async function loadExampleTarget() {
  const { engine: kind } = get();
  if (!kind) return;
  const src = `difference() {
  union() {
    cube([46, 22, 5]);
    translate([0, 0, 5]) cube([6, 22, 18]);
  }
  for (x = [14, 36]) translate([x, 11, -1]) cylinder(d = 6.5, h = 7, $fn = 64);
  translate([-1, 11, 15]) rotate([0, 90, 0]) cylinder(d = 5, h = 8, $fn = 48);
}
translate([25, 11, 5]) cylinder(d = 8, h = 3, $fn = 64);
`;
  const out = await renderProject(engines[kind], { files: { "example.scad": src }, main: "example.scad" }, { trace: false });
  if (out.ok && out.mesh) await setTarget(targetFrom("example bracket", { positions: out.mesh.positions, indices: out.mesh.indices }));
  else set({ renderError: "Could not build the example target." });
}

// --- Sections ---------------------------------------------------------------

/** Cut target and model at `at` along an axis (null closes the section). */
export function setSection(section: { axis: "x" | "y" | "z"; at: number } | null) {
  set({ section });
  recomputeSection();
}

function recomputeSection() {
  const { section, target, render } = get();
  if (!section) return set({ sectionResult: null });
  const frame = axisPlane(section.axis, section.at);
  set({
    sectionResult: {
      target: target ? sectionMesh(target.mesh, frame, { simplify: 0.005 }) : null,
      model: render?.ok && render.mesh ? sectionMesh(render.mesh, frame, { simplify: 0.005 }) : null,
    },
  });
}

useApp.subscribe((s, prev) => {
  if (s.section && (s.render !== prev.render || s.target !== prev.target)) recomputeSection();
});
