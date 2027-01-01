# ScadDesigner — working on the code

A Vite + React + three.js app with a pure TypeScript core, a Node side (native OpenSCAD, render service, MCP server) and no backend of its own. See README.md for what it does.

## Layout

| Path | What | Pure? |
|---|---|---|
| `src/core/scad/` | OpenSCAD lexer, statement-level parser, source tagging (`instrument.ts`), code ↔ tag lookups (`trace.ts`), notes in the code (`notes.ts`), log parsing, the agent's coding primitives — numbered reading, exact-replacement edits, search, outline, symbols (`code-tools.ts`) | yes |
| `src/core/mesh/` | Mesh type and utilities, STL/3MF/OBJ readers, STL writer, test primitives | yes |
| `src/core/analysis/` | Signed distance (BVH), sampling, compare + hotspots, volume difference, sections, OpenSCAD snippets from sections, colour-map fields, the face at a point read as a plane or cylinder (`feature.ts`), faces/edges/corners recovered from a mesh (`topology.ts`), thickness and clearance at a point (`measure.ts`), whether a mesh prints (`printability.ts`) | yes |
| `src/core/raster/` | Software rasteriser and PNG encoder for headless pictures | yes |
| `src/engine/` | Engine interface, render pipeline, WebAssembly worker engine, HTTP engine, render-service wire format and argument check | pipeline/wire yes |
| `src/workspace/` | The agent-facing workspace (target, render, compare, view, section, inspect, trace, print and parameter checks) as JSON + PNG; which parameter values to try (`param-check.ts`); the workflows as prompts and guide topics (`skills.ts`) | yes (engine injected) |
| `src/node/` | Native OpenSCAD engine, project loading from disk, render service, MCP server; `mcp/project-session.ts` is the project the code tools read and edit | no |
| `src/core/catalog/` | Catalog launch links (`#open`/`#save`), the save-back client (print-vault's apps contract, version 1), which kind of save to offer | yes (fetch injected) |
| `public/print-vault-app.json` | The manifest a catalog installs ScadDesigner from: relative URLs, permissions. `manifest.test.ts` checks it hands over the links `readLaunch` reads. print-vault lists ScadDesigner as verified (`src/lib/apps/verified/index.ts`) and reads this file from `main`, so a push to `main` reaches catalogs as an update for their admins to approve. Its `version` must match `package.json` | — |
| `src/app/` | React UI, store (zustand), scene controller (three.js), analysis worker; `catalog.ts` wires the catalog connection | no |
| `skills/` | The agent's workflows (design, recreate, inspect), served over MCP as prompts and the `guide` tool (`src/workspace/skills.ts`, `src/node/skill-files.ts`) and linked for Claude Code from `.claude/skills/`. `src/node/skills.test.ts` checks every `tool { … }` they show against the tool schemas; write tool calls in them that way | — |

Keep new logic in `src/core` (or `src/workspace`) with tests, and keep `src/app`/`src/node` as wiring. The browser and the MCP tools must keep producing the same numbers: both go through `renderProject` and `compareMeshes`.

## Contracts the tests protect

- **Colour tags** (`instrument.ts`): the outermost `color()` wins; children of `linear_extrude`/`rotate_extrude`/`hull`/`minkowski` lose their colour, so those operators are tagged themselves; cut faces keep the cutter's colour; tag colours are `(byte + 0.25) / 255` per channel so truncation and rounding both decode right; the rewrite never adds or removes a newline. `src/node/pipeline.native.test.ts` checks all of this against the real OpenSCAD — if it fails after an OpenSCAD upgrade, OpenSCAD's behaviour changed, not just our code.
- **Deviation sign** (`compare.ts`): positive = the model is short of the target (missing material), negative = it overshoots (excess). Used by the stats, hotspots, maps, legends and every tool description.
- **Bundled libraries** (`src/node/libraries.ts`, `wasm.worker.ts`): both engines use the one pinned BOSL2 zip in `public/libraries` (the fetch script checks a digest of its files) — the worker mounts it, the native engine unpacks it first on `OPENSCADPATH` — so a render is the same in both. A missing `include`/`use` is an error (`missingFilesAreErrors`), never a silent warning.
- **Render service** (`wire.ts`): accepts only the arguments the pipeline builds and paths inside the job; `wire.test.ts` checks that every job the pipeline makes passes. Add a new argument to both or the native engine breaks over HTTP.
- **Printability** (`printability.ts`): the part is judged standing on its lowest point. A face at exactly the overhang limit prints (a 45° chamfer); a flat ceiling up to `maxBridge` is a bridge; overhang width is the smaller of its box side and area over length, so a ring or diagonal strip isn't mistaken for a wide ledge. A shell facing in is a cavity and one with no volume a stray sliver, neither a floating piece. A thin wall needs its far side roughly parallel (within 30°), so the tip of an acute edge isn't one; both faces of a wall are one problem. Vertical walls are judged in nozzle lines, horizontal skins in layers.
- **Code tools** (`project-session.ts`, `code-tools.ts`): they read and write only inside the project folder (no `..`, no symlink out of it) and write only `.scad`; a file is changed only when the agent has read it and it is unchanged since, and the agent's own note edits keep a read file read. An edit is exact text that must match once (or `replace_all`), all edits or none, with an error that says how to fix the call. Every change is followed by `checkProject` (an AST export: parse errors and warnings, no geometry), which goes through the pipeline so the render service accepts it.
- **Catalog save-back** (`src/core/catalog/`): a mesh opened from the catalog is the target and is never replaced by source (`saveChoices` adds next to it); a repeat `mode=new` is answered by the catalog with the model it already made, and `saveWithRecovery` saves there as a version instead of failing; the save link is stripped from the address bar on load and never appears in `window.scadDesigner.state()`. The contract itself is print-vault's `docs/integrations/apps.mdx`; if it changes version, `CONTRACT_VERSION` and the client change with it.
- **Notes in the code** (`notes.ts`): `// @note|@ask|@answer|@done [n] [on [target] [edge|corner]] [at [x, y, z] [edge|corner|face] [x, y, z] …]: text`, in line or block comments; a note's `at` and `element` are its first place, `locations` all of them. A note on its own line is about the statement starting right after it (a call, children included, or a module definition); one trailing code is about the outermost call starting on its line; anything else is about no code. A colon inside the text is no head. Unnumbered notes get the next free number for display, and "new since the last render" is keyed on the number written, so adding a note never makes an old one new. `placeNote` (`place-notes.ts`) puts a note on the render it was read with; the workspace and the browser's analysis worker both call it, so pins and descriptions agree. New notes come from `note-edit.ts`: above the statement that holds the call that made the face clicked (a block comment in front of it when other code comes first on its line), or at the top of the file for a note on the target, followed by a blank line so it never becomes a parameter's customizer description; every edit reads back as about the code it was written for. A note at several places is placed place by place, by each point (`placeAtSeveral`), never by the code below it; the browser writes it as one comment above its first place's code. The browser applies an edit only while the file still holds the text the notes were read from (`writeSource`), in the editor and on disk for a linked file.
- **Faces, edges and corners** (`feature.ts`, `topology.ts`): two triangles are in one face unless they bend more than `CREASE_DEG` (35°, between a 10- and an 11-sided prism, so float noise never decides); the viewport's outlines and the headless pictures use the same angle. An edge is where two faces meet, chained and split at corners (three or more faces, an open rim counting as one); `crisp` is false for scans, told by having practically no exactly coplanar neighbouring triangles (under 2 %) or faces of a triangle or two, and then nothing snaps; a part rounded all over, with no plane or cylinder anywhere, is still crisp. A note on an edge or corner is written next to the code of its smallest face.
- **3MF reading** (`threemf.ts`): base materials and colour groups resolve to per-triangle RGB; components and build items are flattened with their transforms and the model unit.

## Testing

`npm test` runs `src/**/*.test.ts` with Node's test runner through `tsx` (`node:test` + `node:assert/strict`, no Vitest/Jest). Tests named `*.native.test.ts` need `openscad` (2025+, Manifold) and skip without it; set `OPENSCAD_BIN` to point at one.

Write tests that assert observable behaviour and name the rule they protect ("a cut face carries the cutter's tag"), cover the edges where regressions hide, and build fixtures in memory (`src/core/mesh/primitives.ts`, renders through the native engine) rather than committing binary files. Don't assert exact floating-point strings — match the structure and check numbers within a tolerance.

## Code organization

- Route-like UI pieces live in `src/app/panels`, the editor in `src/app/editor`, the viewport in `src/app/viewer`; shared controls in `src/app/ui.tsx`.
- Split on unrelated concerns, not line count; never define a component inside another component.
- Long-running work stays off the main thread: OpenSCAD in `wasm.worker.ts`, comparison and colour maps in `analysis.worker.ts`.
- Optional things degrade to off: no WebAssembly build → the native engine, no native OpenSCAD → the WebAssembly one, neither → a message saying how to get one.

## Prose formatting

Don't hard-wrap prose in comments, Markdown or issue/PR bodies: one line per paragraph or list item.
