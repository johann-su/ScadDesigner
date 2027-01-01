// scad-designer MCP server (stdio). Add it to an agent, e.g. Claude Code:
//
//   claude mcp add scad-designer -- npx tsx /path/to/ScadDesigner/src/node/mcp/main.ts
//
// It renders with the native OpenSCAD on this machine (OPENSCAD_BIN, or `openscad` on the PATH; a 2025+ build with the Manifold backend — source tags need its per-triangle colours). stdout carries only protocol messages; everything else goes to stderr.

import { createInterface } from "node:readline";
import { NativeEngine } from "@/node/native-engine";
import { Workspace } from "@/workspace/workspace";
import { loadSkills } from "@/node/skill-files";
import { createHandler } from "./protocol";
import { createPrompts, createTools, serverInstructions } from "./tools";

const engine = new NativeEngine();
// The workflows in skills/ reach the model as the guide tool and the person as prompts.
const skills = loadSkills();
const handle = createHandler(
  { name: "scad-designer", version: "0.1.0", instructions: serverInstructions(skills) },
  createTools(engine, new Workspace(engine), skills),
  (err) => process.stderr.write(`scad-designer: ${(err as Error)?.stack ?? String(err)}\n`),
  createPrompts(skills),
);

const info = await engine.info();
process.stderr.write(info.version ? `scad-designer: OpenSCAD ${info.version}\n` : "scad-designer: openscad not found — set OPENSCAD_BIN\n");

// One request at a time: renders are CPU-bound and the workspace is shared state.
let queue = Promise.resolve();
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  queue = queue.then(async () => {
    const response = await handle(line);
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  });
});
