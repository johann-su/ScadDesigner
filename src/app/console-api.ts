// window.scadDesigner: the workspace for a person at the devtools console or an agent driving the browser (Chrome DevTools MCP, Playwright MCP, Claude in Chrome). Every call goes through the same actions as the UI, so what it does is what you see. Results are plain JSON; geometry stays in the page.

import { useApp, type ModelMode, type TargetMode, type ViewName } from "./store";
import { compareNow, editFile, loadExampleTarget, openTargetFile, placeTargetOnBed, renderNow, revealLine, selectTags, setModelMode, setTargetMode, setTolerance } from "./actions";

function summary() {
  const s = useApp.getState();
  const r = s.render;
  const c = s.comparison?.result;
  return {
    main: s.main,
    engine: s.engine,
    render: r
      ? {
          ok: r.ok,
          ms: Math.round(r.ms),
          diagnostics: r.diagnostics,
          echo: r.echo,
          triangles: r.mesh ? r.mesh.indices.length / 3 : 0,
          parts: r.tags.filter((t) => r.triTags?.includes(t.tag)).map((t) => ({ tag: t.tag, line: t.line, file: t.file, call: t.snippet })),
        }
      : null,
    target: s.target ? { name: s.target.name, ...s.target.info } : null,
    // Where "Save to catalog" goes, if a catalog launched this tab. The save link itself stays out: it is a credential.
    catalog: s.catalog
      ? { status: s.catalog.status, message: s.catalog.message, model: s.catalog.session?.model ?? null, file: s.catalog.session?.file ?? null, modes: s.catalog.session?.modes ?? [] }
      : null,
    selected: s.selected.map((tag) => ({ tag, line: r?.tags[tag - 1]?.line, call: r?.tags[tag - 1]?.snippet })),
    // The notes in the code (// @note …) as the last render placed them.
    notes: (s.notes?.placed ?? []).map((n) => ({ id: n.id, kind: n.kind, text: n.text, ...(n.answer ? { answer: n.answer } : {}), on: n.on, line: n.line, code: n.code ? { line: n.code.line, call: n.code.call } : null, pin: n.pin ?? null, surface: n.surface?.summary ?? null, ...(n.element ? { element: n.element, [n.element]: (n.edge ?? n.corner)?.summary } : {}), ...(n.locations ? { locations: n.locations.map((l) => ({ n: l.n, element: l.element ?? "face", pin: l.pin ?? null, on: (l.edge ?? l.corner ?? l.surface)?.summary ?? null, ...(l.warning ? { warning: l.warning } : {}) })) } : {}), ...(n.warning ? { warning: n.warning } : {}) })),
    fit: c
      ? {
          tolerance: s.tolerance,
          onTarget: c.target,
          onModel: c.model,
          volume: s.comparison?.volume ? { missing: s.comparison.volume.missing, excess: s.comparison.volume.excess } : null,
          worstParts: c.tags.slice(0, 10).map((t) => ({ ...t, line: r?.tags[t.tag - 1]?.line })),
          hotspots: c.hotspots.map((h) => ({ ...h, nearestLines: h.tags.map((t) => r?.tags[t.tag - 1]?.line) })),
        }
      : null,
  };
}

const api = {
  /** Everything the panels show, as JSON. */
  state: summary,
  /** Replace the main file's source (or another file's) and render. */
  async setSource(text: string, file?: string) {
    editFile(file ?? useApp.getState().main, text);
    await renderNow();
    return summary();
  },
  async render() {
    await renderNow();
    return summary();
  },
  /** Load a target mesh from a URL the page may fetch. */
  async openTarget(url: string) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    const name = decodeURIComponent(new URL(url, location.href).pathname.split("/").pop() || "target.stl");
    await openTargetFile(new File([await res.arrayBuffer()], name));
    return summary();
  },
  async exampleTarget() {
    await loadExampleTarget();
    return summary();
  },
  async placeTargetOnBed() {
    await placeTargetOnBed();
    return summary();
  },
  async compare(tolerance?: number) {
    if (tolerance) setTolerance(tolerance);
    await compareNow();
    return summary().fit;
  },
  show(opts: { model?: ModelMode; target?: TargetMode; view?: ViewName }) {
    if (opts.model) setModelMode(opts.model);
    if (opts.target) setTargetMode(opts.target);
    if (opts.view) useApp.setState({ view: { name: opts.view, seq: Date.now() } });
  },
  /** Highlight what a line of the main file makes, and reveal it in the editor. */
  selectLine(line: number) {
    const s = useApp.getState();
    const tags = s.render?.trace?.tagsOnLine(s.main, line, (s.renderedFiles?.[s.main] ?? "").split("\n").slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0)) ?? [];
    selectTags(tags, false);
    revealLine(s.main, line);
    return tags;
  },
};

export function installConsoleApi() {
  (window as unknown as { scadDesigner: typeof api }).scadDesigner = api;
}
