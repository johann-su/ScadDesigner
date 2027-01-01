import { useEffect, useRef, useState } from "react";
import { SceneController, type HoverInfo, type Mark, type PinScreen } from "./scene";
import { useApp, type ModelMode, type TargetMode, type ViewName } from "../store";
import { dropFiles, selectTags, setModelMode, setTargetMode } from "../actions";
import { openNoteCard, pinDraft, setNoteMode, startDraft } from "../notes";
import { Segmented } from "../ui";
import { NoteOverlay, draftKey, pinKey } from "./NoteOverlay";
import { notePins } from "@/core/analysis/place-notes";
import { noteColor, rgbHex } from "@/core/colormap";
import type { State } from "../store";

const DONE_COLOR = "#929ca8";

/** What to keep lit in the viewport: the places of the note being written, or of the open note, in its colour. */
function marksOf(s: State): Mark[] {
  if (s.draft) {
    const color = rgbHex(noteColor(s.draft.id));
    return s.draft.locations.map((l) => ({ on: s.draft!.on, element: l.element, point: l.point, tri: l.tri, color }));
  }
  const n = s.openNote !== null ? s.notes?.placed.find((p) => p.id === s.openNote) : undefined;
  if (!n) return [];
  const color = n.kind === "done" ? DONE_COLOR : rgbHex(noteColor(n.id));
  const places = n.locations ?? [{ element: n.element, pin: n.pin }];
  return places.flatMap((l) => (l.pin ? [{ on: n.on, element: l.element ?? "face", point: l.pin, color }] : []));
}

const MODEL_MODES: { value: ModelMode; label: string; title: string }[] = [
  { value: "source", label: "Parts", title: "Each piece of code in its own colour" },
  { value: "plain", label: "Plain", title: "One colour" },
  { value: "deviation", label: "Map", title: "Colour the model by its distance from the target" },
];

const TARGET_MODES: { value: TargetMode; label: string; title: string }[] = [
  { value: "ghost", label: "Ghost", title: "See-through, over the model" },
  { value: "solid", label: "Solid", title: "Opaque" },
  { value: "deviation", label: "Map", title: "Colour the target by how far the model is from it" },
  { value: "hidden", label: "Off", title: "Hide the target" },
];

const VIEWS: { value: ViewName; label: string }[] = [
  { value: "iso", label: "Iso" },
  { value: "top", label: "Top" },
  { value: "front", label: "Front" },
  { value: "right", label: "Right" },
];

export function Viewport() {
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<SceneController | null>(null);
  const [hover, setHover] = useState<HoverInfo | null>(null);
  const [pins, setPins] = useState<PinScreen[]>([]);
  // Shift held in note mode: the cards let clicks through, so places under them can be added.
  const [shift, setShift] = useState(false);
  const [dragging, setDragging] = useState(false);
  const noteMode = useApp((s) => s.noteMode);
  // A note card open by the pointer: the hover readout would sit on top of it — unless Shift is held, to find the next place to add.
  const noteCardOpen = useApp((s) => !!s.draft || (s.openNote !== null && !!s.notes?.placed.some((n) => n.id === s.openNote)));
  const modelMode = useApp((s) => s.modelMode);
  const targetMode = useApp((s) => s.targetMode);
  const hasTarget = useApp((s) => !!s.target);
  const hasModel = useApp((s) => !!s.render?.ok);
  const rendering = useApp((s) => s.rendering);
  const comparing = useApp((s) => s.comparing);
  const render = useApp((s) => s.render);
  const tolerance = useApp((s) => s.tolerance);
  const engineReady = useApp((s) => !!s.engine);

  useEffect(() => {
    const sc = new SceneController(host.current!, {
      onPick: (tag) => selectTags(tag ? [tag] : []),
      onHover: setHover,
      // A click beside the part leaves a note being written alone: it closes only with Enter or its buttons.
      onNotePick: (hit, add) => {
        if (hit) void startDraft(hit, add);
      },
      onPins: setPins,
    });
    scene.current = sc;
    const sync = (s: ReturnType<typeof useApp.getState>, prev?: ReturnType<typeof useApp.getState>) => {
      if (!prev || s.render !== prev.render) sc.setModel(s.render?.ok ? s.render.mesh : null, s.render?.ok ? s.render.triTags : null);
      if (!prev || s.target !== prev.target) sc.setTarget(s.target?.mesh ?? null);
      if (!prev || s.fields !== prev.fields) sc.setFields(s.fields, s.fields?.tolerance ?? s.tolerance);
      if (!prev || s.modelMode !== prev.modelMode || s.targetMode !== prev.targetMode) sc.setModes(s.modelMode, s.targetMode);
      if (!prev || s.selected !== prev.selected || s.cursorTags !== prev.cursorTags) sc.setEmphasis(s.selected.length ? s.selected : s.cursorTags);
      if (s.focus && s.focus !== prev?.focus) sc.frameBox(s.focus.min, s.focus.max);
      if (s.view && s.view !== prev?.view) sc.setView(s.view.name);
      if (!prev || s.sectionResult !== prev.sectionResult) sc.setSection(s.sectionResult);
      if (!prev || s.noteMode !== prev.noteMode) sc.setNoteMode(s.noteMode);
      if (!prev || s.snap !== prev.snap) sc.setSnap(s.snap);
      // The draft's text changes on every key; only where it stands matters here.
      if (!prev || s.notes !== prev.notes || s.openNote !== prev.openNote || s.draft?.locations !== prev.draft?.locations || s.draft?.id !== prev.draft?.id) sc.setMarks(marksOf(s));
      if (!prev || s.notes !== prev.notes || s.draft?.locations !== prev.draft?.locations) {
        const list = (s.notes?.placed ?? []).flatMap((n) => notePins(n).map((p) => ({ key: pinKey(n, p.n), at: p.pin })));
        const draft = (s.draft?.locations ?? []).map((l, k) => ({ key: draftKey(k + 1), at: l.point }));
        sc.setPins([...list, ...draft]);
      }
    };
    sync(useApp.getState());
    const unsub = useApp.subscribe((s, prev) => sync(s, prev));
    return () => {
      unsub();
      sc.dispose();
    };
  }, []);

  // N toggles note mode, Escape backs out of it a step at a time — unless the keys are meant for a text field or the editor.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable='true']")) return;
      const s = useApp.getState();
      if (e.key === "n" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setNoteMode(!s.noteMode);
      } else if (e.key === "Escape") {
        // A note being written is not dropped by a stray key: Cancel drops it.
        if (s.draft) return;
        if (s.openNote !== null) openNoteCard(null);
        else if (s.noteMode) setNoteMode(false);
      } else if (e.key === "Enter" && !e.shiftKey && s.draft) {
        e.preventDefault();
        void pinDraft();
      }
    };
    const onShift = (e: KeyboardEvent) => e.key === "Shift" && setShift(e.type === "keydown");
    const onBlur = () => setShift(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keydown", onShift);
    window.addEventListener("keyup", onShift);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keydown", onShift);
      window.removeEventListener("keyup", onShift);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  // Note mode lights what a click would pin to in the colour of the note it would be part of: the one being written, the open one while Shift adds to it, or the next new one.
  const draftId = useApp((s) => s.draft?.id);
  const openNote = useApp((s) => s.openNote);
  const nextId = useApp((s) => s.notes?.nextId ?? 1);
  useEffect(() => {
    scene.current?.setHoverColor(rgbHex(noteColor(draftId ?? (openNote !== null && shift ? openNote : nextId))));
  }, [draftId, openNote, shift, nextId]);

  const site = hover?.tag && render?.tags[hover.tag - 1];
  const showMapLegend = (modelMode === "deviation" && hasModel) || (targetMode === "deviation" && hasTarget);

  return (
    <section
      className={`viewport${dragging ? " is-dropping" : ""}`}
      aria-label="3D view"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void dropFiles(e.dataTransfer.files);
      }}
    >
      {/* While a note is being written, turning the view must not take the focus from its text: pressing on the canvas would. */}
      <div className="viewport-canvas" ref={host} onMouseDown={(e) => useApp.getState().draft && e.preventDefault()} />

      <div className="viewport-bar viewport-bar-top">
        <Segmented label="Model" value={modelMode} options={MODEL_MODES} onChange={setModelMode} disabled={!hasModel} disabledValues={hasTarget ? [] : ["deviation"]} />
        <Segmented label="Target" value={targetMode} options={TARGET_MODES} onChange={setTargetMode} disabled={!hasTarget} disabledValues={hasModel ? [] : ["deviation"]} />
      </div>

      <div className="viewport-bar viewport-bar-bottom">
        <div className="button-row" role="group" aria-label="Views">
          {VIEWS.map((v) => (
            <button key={v.value} className="chip" onClick={() => useApp.setState({ view: { name: v.value, seq: Date.now() } })}>
              {v.label}
            </button>
          ))}
          <button className="chip" onClick={() => scene.current?.frameAll()} title="Fit everything in view">
            Fit
          </button>
          <button
            className={`chip note-chip${noteMode ? " is-on" : ""}`}
            aria-pressed={noteMode}
            onClick={() => setNoteMode(!noteMode)}
            disabled={!hasModel && !hasTarget}
            title="Pin a note where something should change: it is written into the code, next to the line that made that face (N)"
          >
            Note
          </button>
        </div>
        {(rendering || comparing) && <span className="busy">{rendering ? "Rendering…" : "Comparing…"}</span>}
      </div>

      {showMapLegend && (
        <div className="map-legend" aria-label="Deviation colours">
          <span className="swatch excess-far" />
          <span className="swatch excess" />
          <span className="swatch within" />
          <span className="swatch missing" />
          <span className="swatch missing-far" />
          <div className="map-legend-labels">
            <span>−{fmt(tolerance * 5)}</span>
            <span>±{fmt(tolerance)} mm</span>
            <span>+{fmt(tolerance * 5)}</span>
          </div>
          <div className="map-legend-words">
            <span>model too big</span>
            <span>model too small</span>
          </div>
        </div>
      )}

      <NoteOverlay screens={pins} seeThrough={shift && noteMode} />

      {noteMode && (
        <div className="note-hint" role="status">
          Click the part to pin a note · Alt-click pins it on the target · Esc to stop
        </div>
      )}

      {hover && (!noteCardOpen || hover.adding) && (site || hover.snap || hover.deviation !== undefined) && (
        <div className="hover-card" style={{ left: hover.x + 14, top: hover.y + 14 }}>
          {hover.snap ? (
            <div>
              <span className="hover-line">{hover.snap.kind === "edge" ? "Edge" : "Corner"}</span> {hover.snap.summary}
              {hover.snap.tags.length > 0 && ` · line ${[...new Set(hover.snap.tags.map((t) => render?.tags[t - 1]?.line))].join(" / ")}`}
            </div>
          ) : site && (
            <div>
              {noteMode && <><span className="hover-line">Face</span> · </>}<span className="hover-line">line {site.line}</span> <code>{site.snippet}</code>
            </div>
          )}
          {hover.deviation !== undefined && (
            <div className={hover.deviation > tolerance ? "is-missing" : hover.deviation < -tolerance ? "is-excess" : "is-within"}>
              {hover.deviation >= 0 ? "+" : "−"}
              {fmt(Math.abs(hover.deviation))} mm {hover.deviation > tolerance ? "short of the target" : hover.deviation < -tolerance ? "past the target" : "on target"}
            </div>
          )}
        </div>
      )}

      {!hasModel && !hasTarget && !rendering && (
        <div className="viewport-empty">
          {engineReady ? (
            <p>Drop a mesh here to recreate it, or a .scad file to open it.</p>
          ) : (
            <p>Looking for OpenSCAD…</p>
          )}
        </div>
      )}
    </section>
  );
}

function fmt(v: number): string {
  return v >= 10 ? v.toFixed(1) : v >= 1 ? v.toFixed(2) : v.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}
