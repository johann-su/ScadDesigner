// The MCP tools run headless, on this machine's disk (the tools themselves are src/workspace/mcp/tools.ts).

import type { Engine } from "@/engine/types";
import { Workspace } from "@/workspace/workspace";
import type { Skill } from "@/workspace/skills";
import type { ToolHost } from "@/workspace/mcp/host";
import { createTools as createToolsFor } from "@/workspace/mcp/tools";
import { nodeHost } from "./node-host";

export { createPrompts, INSTRUCTIONS, serverInstructions, toolJson } from "@/workspace/mcp/tools";

export function createTools(engine: Engine, ws = new Workspace(engine), skills: readonly Skill[] = [], host: ToolHost = nodeHost()) {
  return createToolsFor(engine, ws, skills, host);
}
