import { useEffect } from "react";
import { TopBar } from "./panels/TopBar";
import { ScadEditor } from "./editor/ScadEditor";
import { ConsolePanel } from "./panels/ConsolePanel";
import { Viewport } from "./viewer/Viewport";
import { Inspector } from "./panels/Inspector";
import { dropFiles, probeEngines } from "./actions";
import { initCatalog } from "./catalog";
import { resumeAgent } from "./agent-bridge";
import { Splitter } from "./ui";

export function App() {
  useEffect(() => {
    void probeEngines();
    // Opened from a catalog (print-vault's apps): load the file it handed over and connect "Save to catalog".
    void initCatalog();
    // Connected to an agent last time: connect again.
    resumeAgent();
    // Files dropped anywhere outside the viewport count too.
    const over = (e: DragEvent) => e.preventDefault();
    const drop = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer?.files.length) void dropFiles(e.dataTransfer.files);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);

  return (
    <div className="app">
      <TopBar />
      <main className="workspace">
        <div className="code-column">
          <ScadEditor />
          <div className="console-pane">
            <ConsolePanel />
            <Splitter edge="top" variable="--console-height" storageKey="scad-designer:console-height" label="Resize code and console" />
          </div>
          <Splitter edge="right" variable="--code-width" storageKey="scad-designer:code-width" label="Resize code and 3D view" />
        </div>
        <Viewport />
        <Inspector />
      </main>
    </div>
  );
}
