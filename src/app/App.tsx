import { useEffect } from "react";
import { TopBar } from "./panels/TopBar";
import { ScadEditor } from "./editor/ScadEditor";
import { ConsolePanel } from "./panels/ConsolePanel";
import { Viewport } from "./viewer/Viewport";
import { Inspector } from "./panels/Inspector";
import { dropFiles, probeEngines } from "./actions";

export function App() {
  useEffect(() => {
    void probeEngines();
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
          <ConsolePanel />
        </div>
        <Viewport />
        <Inspector />
      </main>
    </div>
  );
}
