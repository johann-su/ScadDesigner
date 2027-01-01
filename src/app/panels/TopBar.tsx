import { useApp, type EngineKind } from "../store";
import { canLinkFiles, openScad, openTargetFile, renderNow, saveScad, setEngine, unlink } from "../actions";
import { CatalogControls } from "./CatalogControls";
import { AgentControl } from "./AgentControl";

export function TopBar() {
  const main = useApp((s) => s.main);
  const unsaved = useApp((s) => s.unsaved);
  const linked = useApp((s) => s.linked);
  const engine = useApp((s) => s.engine);
  const engines = useApp((s) => s.engines);
  const rendering = useApp((s) => s.rendering);
  const autoRender = useApp((s) => s.autoRender);
  const catalogConnected = useApp((s) => !!s.catalog?.session);

  const engineOptions: { value: EngineKind; label: string; version: string | null }[] = [
    { value: "wasm", label: "In the browser", version: engines.wasm },
    { value: "native", label: "Native", version: engines.native },
  ];

  return (
    <header className="topbar">
      <div className="brand" aria-label="ScadDesigner">
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden>
          <path d="M4 18h16M4 18V8l6-4v14M10 18V10h10v8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
          <circle cx="15" cy="14" r="1.6" fill="currentColor" />
        </svg>
        <span>ScadDesigner</span>
      </div>

      <div className="file">
        <span className="file-name" title={main}>
          {main}
        </span>
        {unsaved && <span className="unsaved-dot" title="Unsaved changes" aria-label="Unsaved changes" />}
        {linked && (
          <button className="linked-chip" onClick={unlink} title="Changes to this file on disk load here automatically. Click to stop following it.">
            Linked to disk
          </button>
        )}
        <button className="button is-quiet" onClick={() => void openScad()} title={canLinkFiles ? "Open a .scad file and follow its changes on disk" : "Open a .scad file"}>
          Open…
        </button>
        <button className="button is-quiet" onClick={() => void saveScad()} title={catalogConnected ? "Save to a file on this computer" : "Save (Ctrl/Cmd+S)"}>
          Save
        </button>
        <button
          className="button is-quiet"
          onClick={() => {
            const input = document.createElement("input");
            input.type = "file";
            input.accept = ".stl,.3mf,.obj";
            input.onchange = () => input.files?.[0] && void openTargetFile(input.files[0]);
            input.click();
          }}
        >
          Open target…
        </button>
      </div>

      <CatalogControls />
      <AgentControl />

      <div className="render-controls">
        <label className="engine-select">
          <span className="visually-hidden">OpenSCAD engine</span>
          <select value={engine ?? ""} onChange={(e) => setEngine(e.target.value as EngineKind)} disabled={!engines.probed}>
            {!engine && <option value="">{engines.probed ? "No OpenSCAD found" : "Finding OpenSCAD…"}</option>}
            {engineOptions.map((o) => (
              <option key={o.value} value={o.value} disabled={!o.version}>
                {o.label}
                {o.version ? ` (OpenSCAD ${o.version})` : " (not available)"}
              </option>
            ))}
          </select>
        </label>
        <label className="toggle" title="Render a moment after you stop typing">
          <input type="checkbox" checked={autoRender} onChange={(e) => useApp.setState({ autoRender: e.target.checked })} />
          Auto
        </label>
        <button className="button is-primary" onClick={() => void renderNow()} disabled={!engine}>
          {rendering ? "Rendering…" : "Render"}
          <kbd>{navigator.platform.includes("Mac") ? "⌘↵" : "Ctrl+↵"}</kbd>
        </button>
      </div>
    </header>
  );
}
