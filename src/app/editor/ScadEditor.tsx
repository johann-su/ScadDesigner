// The code editor (CodeMirror 6) and its half of the code ↔ geometry link: a gutter of part colours beside every line that makes geometry (the same colours the viewport paints those faces in), the selected part's source highlighted, OpenSCAD's diagnostics inline, and the cursor reporting which parts it sits in.

import { useEffect, useRef } from "react";
import { basicSetup } from "codemirror";
import { EditorView, Decoration, GutterMarker, gutter, keymap, type DecorationSet } from "@codemirror/view";
import { EditorState, RangeSet, StateEffect, StateField, type Extension } from "@codemirror/state";
import { indentWithTab } from "@codemirror/commands";
import { setDiagnostics, type Diagnostic as CmDiagnostic } from "@codemirror/lint";
import { scadHighlight, scadLanguage } from "./scad-language";
import { useApp } from "../store";
import { editFile, renderNow, selectTags, setCursorTags } from "../actions";
import { saveShortcut } from "../catalog";
import { rgbHex, tagColor } from "@/core/colormap";

class PartMarker extends GutterMarker {
  constructor(readonly tags: number[]) {
    super();
  }
  eq(other: PartMarker) {
    return other.tags.join() === this.tags.join();
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = "sd-part-swatch";
    el.style.background = this.tags.length === 1 ? rgbHex(tagColor(this.tags[0])) : `linear-gradient(${this.tags.map((t) => rgbHex(tagColor(t))).join(",")})`;
    el.dataset.tags = this.tags.join(",");
    el.title = "Show what this line makes";
    return el;
  }
}

const setParts = StateEffect.define<RangeSet<GutterMarker>>();
const partsField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setParts)) return e.value;
    return value.map(tr.changes);
  },
});

const setMarks = StateEffect.define<DecorationSet>();
const marksField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setMarks)) return e.value;
    return value.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

const selectedMark = Decoration.mark({ class: "sd-selected-code" });
const selectedLine = Decoration.line({ class: "sd-selected-line" });

const partsGutter: Extension = [
  partsField,
  gutter({
    class: "sd-parts-gutter",
    markers: (view) => view.state.field(partsField),
    domEventHandlers: {
      mousedown(_view, _line, event) {
        const tags = (event.target as HTMLElement)?.dataset?.tags;
        if (!tags) return false;
        selectTags(tags.split(",").map(Number), false);
        return true;
      },
    },
  }),
];

export function ScadEditor() {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const activeRef = useRef(useApp.getState().active);

  // Create the editor once.
  useEffect(() => {
    const state = useApp.getState();
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: state.files[state.active] ?? "",
        extensions: [
          basicSetup,
          scadLanguage,
          scadHighlight,
          partsGutter,
          marksField,
          keymap.of([
            indentWithTab,
            { key: "Mod-Enter", run: () => (void renderNow(), true) },
            { key: "Mod-s", run: () => (saveShortcut(), true), preventDefault: true },
          ]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) editFile(activeRef.current, u.state.doc.toString());
            if (u.selectionSet || u.docChanged) reportCursor(u.state);
          }),
          EditorView.lineWrapping,
        ],
      }),
    });
    view.current = v;
    return () => v.destroy();
  }, []);

  // Follow the store: active file, outside edits (a linked file changed on disk), renders, selection, reveal requests.
  useEffect(() => {
    const apply = () => {
      const v = view.current;
      if (!v) return;
      const s = useApp.getState();
      const text = s.files[s.active] ?? "";
      if (s.active !== activeRef.current || v.state.doc.toString() !== text) {
        activeRef.current = s.active;
        v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
      }
    };
    apply();
    return useApp.subscribe((s, prev) => {
      if (s.active !== prev.active || s.files !== prev.files) apply();
      if (s.render !== prev.render || s.active !== prev.active) refreshAnnotations();
      if (s.selected !== prev.selected || s.render !== prev.render) refreshMarks();
      if (s.reveal && s.reveal !== prev.reveal) reveal();
    });
  }, []);

  function sourceMatchesRender(): boolean {
    const s = useApp.getState();
    return !!s.renderedFiles && s.renderedFiles[s.active] === view.current?.state.doc.toString();
  }

  function refreshAnnotations() {
    const v = view.current;
    const s = useApp.getState();
    if (!v) return;
    const doc = v.state.doc;
    // Diagnostics for this file, on their lines.
    const diags: CmDiagnostic[] = (s.render?.diagnostics ?? [])
      .filter((d) => d.line !== undefined && (d.file === s.active || (d.file === undefined && s.active === s.main)))
      .map((d) => {
        const line = doc.line(Math.min(Math.max(1, d.line!), doc.lines));
        return { from: line.from, to: line.to, severity: d.severity === "error" ? "error" : d.severity === "warning" ? "warning" : "info", message: d.message };
      });
    v.dispatch(setDiagnostics(v.state, diags));
    // Part swatches, only while the text is what was rendered.
    const byLine = new Map<number, number[]>();
    if (s.render?.ok && sourceMatchesRender()) {
      const present = new Set(s.render.triTags);
      for (const site of s.render.tags) {
        if (site.file !== s.active || !present.has(site.tag) || site.line > doc.lines) continue;
        const list = byLine.get(site.line) ?? [];
        list.push(site.tag);
        byLine.set(site.line, list);
      }
    }
    const markers = [...byLine.entries()].sort((a, b) => a[0] - b[0]).map(([line, tags]) => new PartMarker(tags).range(doc.line(line).from));
    v.dispatch({ effects: setParts.of(RangeSet.of(markers)) });
  }

  function refreshMarks() {
    const v = view.current;
    const s = useApp.getState();
    if (!v) return;
    const ranges = [];
    if (s.render?.ok && sourceMatchesRender()) {
      const doc = v.state.doc;
      for (const tag of s.selected) {
        const site = s.render.tags[tag - 1];
        if (!site || site.file !== s.active || site.end > doc.length) continue;
        ranges.push(selectedMark.range(site.nameStart, Math.min(site.end, doc.length)));
        for (let l = site.line; l <= Math.min(site.endLine, doc.lines); l++) ranges.push(selectedLine.range(doc.line(l).from));
      }
    }
    v.dispatch({ effects: setMarks.of(Decoration.set(ranges, true)) });
  }

  function reveal() {
    const v = view.current;
    const r = useApp.getState().reveal;
    if (!v || !r || r.file !== activeRef.current) return;
    const to = Math.min(r.to, v.state.doc.length);
    v.dispatch({ selection: { anchor: Math.min(r.from, to) }, effects: EditorView.scrollIntoView(r.from, { y: "center" }) });
  }

  function reportCursor(state: EditorState) {
    const s = useApp.getState();
    const trace = s.render?.ok ? s.render.trace : null;
    if (!trace || !s.renderedFiles || s.renderedFiles[activeRef.current] !== state.doc.toString()) {
      setCursorTags([]);
      return;
    }
    setCursorTags(trace.tagsAt(activeRef.current, state.selection.main.head));
  }

  return <div className="editor-host" ref={host} />;
}
