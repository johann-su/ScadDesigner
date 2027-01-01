#!/usr/bin/env node
// Start ScadDesigner's MCP server — what an agent's app (Claude Desktop, Claude Code, Codex…) runs on this computer:
//
//   node /path/to/ScadDesigner/bin/scad-designer-mcp.mjs
//
// It uses this checkout's tsx and tsconfig, so the server's imports resolve whatever folder the app starts it in (run `npm install` in the checkout once). Settings come from the environment: SCAD_DESIGNER_ORIGINS for a ScadDesigner hosted elsewhere, see src/node/mcp/main.ts.

import { fileURLToPath } from "node:url";
import { register } from "tsx/esm/api";

const root = new URL("../", import.meta.url);
register({ tsconfig: fileURLToPath(new URL("tsconfig.json", root)) });
await import(new URL("src/node/mcp/main.ts", root).href);
