// scad-designer MCP server (stdio). Add it to an agent's app on this computer, through the launcher (bin/scad-designer-mcp.mjs), which resolves this checkout's imports from any folder — e.g. Claude Code:
//
//   claude mcp add --scope user scad-designer -e SCAD_DESIGNER_ORIGINS=https://scad.example.com -- node /path/to/ScadDesigner/bin/scad-designer-mcp.mjs
//
// With a ScadDesigner tab connected (the person opens the app in a browser on this machine — served here or from its site — and connects it to an agent on this computer), the tools run in that tab, on what the person sees, and nothing passes through the site (bridge.ts); without one they run here, headless, with the native OpenSCAD (OPENSCAD_BIN, or `openscad` on the PATH; a 2025+ build with the Manifold backend — source tags need its per-triangle colours). stdout carries only protocol messages; everything else goes to stderr.
//
// SCAD_DESIGNER_AGENT_PORT sets the bridge's port (default 7318); SCAD_DESIGNER_ORIGINS lists, comma-separated, the addresses other than this machine the app may connect from: where ScadDesigner is hosted, e.g. https://scad.example.com. (Agents in Claude, ChatGPT or Open WebUI connect to the hosted app's own endpoint instead: src/node/mcp/hub.ts.)

import { createInterface } from "node:readline";
import { NativeEngine } from "@/node/native-engine";
import { Workspace } from "@/workspace/workspace";
import { loadSkills } from "@/node/skill-files";
import { createHandler } from "@/workspace/mcp/protocol";
import { createPrompts, createTools, serverInstructions } from "./tools";
import { nodeHost } from "./node-host";
import { DEFAULT_AGENT_PORT, TabBridge } from "./bridge";

const VERSION = "0.1.0";
const log = (msg: string) => process.stderr.write(`scad-designer: ${msg}\n`);
const engine = new NativeEngine();
// The workflows in skills/ reach the model as the guide tool and the person as prompts.
const skills = loadSkills();

const port = Number(process.env.SCAD_DESIGNER_AGENT_PORT ?? DEFAULT_AGENT_PORT);
let bridgeState = "starting";
const host = nodeHost({
  where: () =>
    `headless, with this machine's OpenSCAD. ${
      bridgeState === "listening"
        ? `No ScadDesigner tab is connected: when the person opens ScadDesigner in a browser on this machine and connects it to an agent on this computer (Connect agent), the tools work in that tab instead, on what they see (it finds this server at 127.0.0.1:${bridge.port}; an app served from elsewhere must be listed in SCAD_DESIGNER_ORIGINS).`
        : `The browser bridge is off: ${bridgeState}.`
    }`,
});
const bridge = new TabBridge({ port, origins: (process.env.SCAD_DESIGNER_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean), files: { read: host.readFile, write: host.writeFile, loadProject: host.loadProject }, version: VERSION, log });

const handle = createHandler(
  { name: "scad-designer", version: VERSION, instructions: serverInstructions(skills, { localTab: true }) },
  createTools(engine, new Workspace(engine), skills, host),
  (err) => log((err as Error)?.stack ?? String(err)),
  createPrompts(skills),
);

const info = await engine.info();
log(info.version ? `OpenSCAD ${info.version}` : "openscad not found — set OPENSCAD_BIN (a connected browser tab renders with its own)");
bridgeState = (await bridge.start()) ? "listening" : `port ${port} is in use (another scad-designer server?); set SCAD_DESIGNER_AGENT_PORT`;
log(bridgeState === "listening" ? `browser bridge on 127.0.0.1:${bridge.port}` : `browser bridge off: ${bridgeState}`);

/** A tool call goes to the connected tab, except guide: the workflows are read here. */
async function respond(line: string): Promise<unknown> {
  let msg: { method?: string; id?: unknown; params?: { name?: string } } | null = null;
  try {
    msg = JSON.parse(line);
  } catch {
    // The handler answers malformed input.
  }
  if (msg?.method === "tools/call" && bridge.connected && msg.params?.name !== "guide") {
    try {
      return await bridge.forward(msg as Parameters<TabBridge["forward"]>[0]);
    } catch (err) {
      return { jsonrpc: "2.0", id: msg.id ?? null, result: { content: [{ type: "text", text: `${(err as Error).message} Call it again to run it here, headless, or ask the person to reconnect the tab.` }], isError: true } };
    }
  }
  return handle(line);
}

// One request at a time: renders are CPU-bound and the workspace is shared state.
let queue = Promise.resolve();
createInterface({ input: process.stdin })
  .on("line", (line) => {
    if (!line.trim()) return;
    queue = queue.then(async () => {
      const response = await respond(line);
      if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
    });
  })
  .on("close", () => bridge.close());
