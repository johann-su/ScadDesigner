// OpenSCAD's messages for the last render: errors and warnings (click to go to the line), echo() output, timing.

import { useApp } from "../store";
import { revealLine } from "../actions";

export function ConsolePanel() {
  const render = useApp((s) => s.render);
  const error = useApp((s) => s.renderError);
  const engine = useApp((s) => s.engine);
  const engines = useApp((s) => s.engines);
  const main = useApp((s) => s.main);

  const noEngine = engines.probed && !engine;
  return (
    <section className="console" aria-label="Console" aria-live="polite">
      {noEngine && (
        <p className="console-line is-error">
          No OpenSCAD found. Run <code>npm run fetch:openscad</code> to install the WebAssembly build, or install OpenSCAD (2025 or newer) and restart <code>npm run dev</code>.
        </p>
      )}
      {error && <p className="console-line is-error">{error}</p>}
      {render && (
        <>
          {render.diagnostics.map((d, i) => (
            <p key={i} className={`console-line is-${d.severity}`}>
              {d.line !== undefined ? (
                <button className="line-link" onClick={() => revealLine(d.file ?? main, d.line!)}>
                  {d.file && d.file !== main ? `${d.file}:` : "line "}
                  {d.line}
                </button>
              ) : null}
              {d.message}
            </p>
          ))}
          {render.echo.map((e, i) => (
            <p key={`e${i}`} className="console-line is-echo">
              {e}
            </p>
          ))}
          <p className="console-line is-meta">
            {render.ok ? `Rendered ${(render.mesh!.indices.length / 3).toLocaleString()} triangles` : "Render failed"} in {(render.ms / 1000).toFixed(2)} s
            {engine ? ` with ${engine === "wasm" ? "OpenSCAD in the browser" : "native OpenSCAD"}` : ""}.
          </p>
        </>
      )}
    </section>
  );
}
