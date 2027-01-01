// The agent's tools on this tab (loaded when a tab connects, see agent-bridge.ts): the same tools as headless (src/workspace/mcp/tools.ts) on this tab's OpenSCAD, with the editor as the project. A render is the app's render, so it shows in the viewport with its notes; an edit lands in the editor (and on disk for a linked file); the target and the notes are the ones the person sees, and what the person does in between is taken up before each call.

import { useApp } from "./store";
import { currentEngine, clearTarget, editFile, renderNow, setProject, showTarget, writeSource } from "./actions";
import type { Engine } from "@/engine/types";
import type { Project, ParamValue, RenderOutput } from "@/engine/pipeline";
import type { Mesh } from "@/core/mesh/mesh";
import { Workspace, WorkspaceError, type TargetTransform } from "@/workspace/workspace";
import { createHandler } from "@/workspace/mcp/protocol";
import { createTools } from "@/workspace/mcp/tools";
import { Freshness, fromBase64, SessionError, toBase64, type ProjectAccess, type ToolHost } from "@/workspace/mcp/host";

const get = useApp.getState;
const set = useApp.setState;
const READABLE = /\.(scad|json|csv|dat|txt|svg|dxf)$/i;

/** The editor's files as the agent's project. */
class EditorSession implements ProjectAccess {
  private fresh = new Freshness();
  /** The .scad file on disk the agent loaded into the editor, if it did. */
  private loaded: { main: string; root: string } | null = null;
  readonly inMemory = false;

  get mainPath() {
    return this.loaded?.main ?? `${get().main} (in the editor)`;
  }

  get root() {
    return this.loaded?.root ?? null;
  }

  hasProject() {
    return true;
  }

  openDisk(main: string, root: string, project: Project) {
    setProject(project.files, project.main);
    this.loaded = { main, root };
    this.fresh.clear();
  }

  openInline(project: Project) {
    setProject(project.files, project.main);
    this.loaded = null;
    this.fresh.clear();
    for (const [name, text] of Object.entries(project.files)) this.fresh.seen(name, text);
  }

  async openPath(): Promise<void> {
    throw new SessionError(`In the browser the project is the editor's files (${Object.keys(get().files).join(", ")}): read them by name, or render { path } to load a file from disk into the editor.`);
  }

  async current(): Promise<Project> {
    const { files, main } = get();
    return { files, main };
  }

  name(file?: string): string {
    const { files, main } = get();
    if (file === undefined) return main;
    let name = file;
    if (this.loaded && file.startsWith(`${this.loaded.root}/`)) name = file.slice(this.loaded.root.length + 1);
    if (name.startsWith("/") || name.split("/").includes("..")) throw new SessionError(`${file}: in the browser the project is the editor's files: ${Object.keys(files).join(", ")}.`);
    return name;
  }

  shown(name: string): string {
    return name;
  }

  async list(): Promise<string[]> {
    return Object.keys(get().files).filter((n) => /\.scad$/i.test(n)).sort();
  }

  async read(name: string): Promise<string | null> {
    if (!READABLE.test(name)) throw new SessionError(`${name}: only .scad and text data files can be read.`);
    return get().files[name] ?? null;
  }

  async write(name: string, text: string): Promise<void> {
    if (!/\.scad$/i.test(name)) throw new SessionError(`${name}: only .scad files can be written.`);
    const before = get().files[name];
    if (before === undefined) editFile(name, text);
    else {
      // Through the editor's own write: refused if the person changed it meanwhile; a linked file is written on disk too.
      const refused = await writeSource(name, before, text);
      if (refused) throw new SessionError(refused);
    }
    this.fresh.seen(name, text);
  }

  seen(name: string, text: string) {
    this.fresh.seen(name, text);
  }

  forget(name: string) {
    this.fresh.forget(name);
  }

  lastSeen(name: string) {
    return this.fresh.lastSeen(name);
  }

  assertFresh(name: string, now: string) {
    this.fresh.assertFresh(name, now, "the person may have edited it in the editor, or a note was added");
  }
}

/** The Workspace on the app's state: renders are the app's, the target is the one shown. */
class TabWorkspace extends Workspace {
  private adoptedRender: RenderOutput | null = null;
  private adoptedTarget: unknown = null;

  override async render(project: Project, parameters?: Record<string, ParamValue>, signal?: AbortSignal) {
    const summary = await super.render(project, parameters, signal);
    const values = get().paramValues;
    return Object.keys(values).length ? { ...summary, customizer: { values, note: "rendered with the customizer values set in the app" } } : summary;
  }

  protected override async produce(project: Project, parameters?: Record<string, ParamValue>): Promise<{ project: Project; output: RenderOutput }> {
    const s = get();
    if (project.main !== s.main || project.files !== s.files) setProject(project.files, project.main);
    if (parameters) set({ paramValues: { ...parameters } });
    const seq = get().renderSeq;
    await renderNow();
    const after = get();
    if (after.renderSeq === seq || !after.render) throw new WorkspaceError(after.renderError ?? (after.engine ? "The render was interrupted by another one: render again." : "The app has no OpenSCAD engine yet."));
    this.adoptedRender = after.render;
    return { project: { files: after.renderedFiles ?? after.files, main: after.main }, output: after.render };
  }

  override setTarget(name: string, mesh: Mesh, transform: TargetTransform = {}) {
    const info = super.setTarget(name, mesh, transform);
    // The app sets the target at once (the worker and the comparison follow): note it now, so the next call doesn't take it up again.
    void showTarget(name.split("/").pop() ?? name, this.target!.mesh);
    this.adoptedTarget = get().target;
    return info;
  }

  override closeTarget() {
    const closed = super.closeTarget();
    clearTarget();
    this.adoptedTarget = null;
    return closed;
  }

  /** Take up what the person did in the app since the last call: a render, a target opened or closed. */
  syncFromApp() {
    const s = get();
    if (s.render && s.render !== this.adoptedRender && s.renderedFiles) {
      this.adopt({ files: s.renderedFiles, main: s.main }, s.render);
      this.adoptedRender = s.render;
    }
    if (s.target !== this.adoptedTarget) {
      if (s.target) super.setTarget(s.target.name, s.target.mesh);
      else super.closeTarget();
      this.adoptedTarget = s.target;
    }
  }
}

/** The app's engine as it is at each call (the person may switch between the browser's and the native one). */
const engine: Engine = {
  get name() {
    return currentEngine()?.name ?? "none";
  },
  run(job, signal) {
    const e = currentEngine();
    if (!e) throw new WorkspaceError("The app has no OpenSCAD engine yet.");
    return e.run(job, signal);
  },
  async info() {
    const e = currentEngine();
    return e?.info ? e.info() : { name: e?.name ?? "none" };
  },
};

/** Asks the agent's server for a file of the call being run. */
export type FileOp = (op: "read" | "write" | "project", path: string, base64?: string) => Promise<Record<string, any>>;

/** The tools on this tab: handle runs one JSON-RPC tools/call; sync takes up what the person did in the app first. */
export function createTabTools(fileOp: FileOp) {
  const session = new EditorSession();
  const workspace = new TabWorkspace(engine);
  const host: ToolHost = {
    session,
    where: "in the person's ScadDesigner tab, with its OpenSCAD: the project is what its editor holds, renders show in their viewport, and edits land in the editor (and on disk for a linked file)",
    async readFile(path) {
      const r = await fileOp("read", path);
      return { path: r.path, bytes: fromBase64(r.base64) };
    },
    async writeFile(path, bytes) {
      return (await fileOp("write", path, toBase64(bytes))).path;
    },
    async loadProject(path) {
      const r = await fileOp("project", path);
      const assets = Object.fromEntries(Object.entries((r.assets ?? {}) as Record<string, string>).map(([k, v]) => [k, fromBase64(v)]));
      return { main: r.main, root: r.root, project: { files: r.files, main: r.projectMain, ...(Object.keys(assets).length ? { assets } : {}) } };
    },
  };
  // guide and the workflows are answered by the server, which has them.
  const handle = createHandler({ name: "scad-designer-tab", version: "0.1.0" }, createTools(engine, workspace, [], host), (err) => console.error("agent tool failed", err));
  return { handle, sync: () => workspace.syncFromApp() };
}

