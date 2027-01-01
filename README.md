# ScadDesigner

An OpenSCAD workspace for recreating a mesh as code, in the browser and for AI agents. Open the mesh you want (a scan, a download, an old STL), write OpenSCAD next to it, and see after every render how far the model is from the target: as one number, as a colour map, per line of code, and as a list of the places where material is missing or in excess. Click a face to jump to the code that made it; put the cursor on a line to see what it makes.

Everything an agent needs is also available headless over MCP — render, compare, pictures, sections, code ↔ geometry tracing — so Claude Code, Codex or any MCP client can run the same loop: measure the target, write `.scad`, render, compare, fix.

## Quick start

```sh
npm install
npm run fetch:openscad   # OpenSCAD's WebAssembly build + BOSL2 into public/ (pinned, checksum-verified)
npm run dev              # http://localhost:5173
```

Drop a mesh (STL, 3MF, OBJ) on the view, or press **Try an example** under Target.

### Engines

| Engine | Where it runs | When |
|---|---|---|
| **In the browser** | OpenSCAD compiled to WebAssembly, in a worker. Nothing leaves your machine. | Default when `npm run fetch:openscad` has run. |
| **Native** | The `openscad` on your machine, behind the dev server (`/api`). Much faster on heavy models (Manifold uses every core). | Offered whenever `npm run dev` finds OpenSCAD 2025+ on the `PATH` (or `OPENSCAD_BIN`). |

Switch in the top bar. A static build (`npm run build`) has only the WebAssembly engine, unless `VITE_RENDER_URL` points it at a render service (`npm run render-server`, loopback only).

Both engines use the same pinned BOSL2 (fetched and checksum-verified by `npm run fetch:openscad`): the browser mounts the zip, the native engine unpacks it once and puts it first on `OPENSCADPATH`, ahead of any BOSL2 installed on the machine, so both give the same numbers. An `include` or `use` OpenSCAD can't find is reported as an error: OpenSCAD itself only warns and renders without it.

Tracing needs OpenSCAD's **Manifold** backend (the default in 2025+ builds): it is what keeps per-triangle colours through booleans.

## Using it

- **Target** — open the mesh to recreate. **Centre on bed** puts it on Z = 0 centred on X/Y; **Corner to origin** puts its lowest corner at the origin, where `cube([w, d, h])` starts. Model in the target's frame.
- **Render** with Ctrl/Cmd+Enter (or let **Auto** render when you stop typing). Errors and warnings appear on their lines and in the console.
- **Fit** — the share of the target within ±tolerance of the model, the RMS deviation, and the volume of material missing and in excess. Change the tolerance in place.
- **Parts** — every piece of geometry by the line of code that made it, with how far that part is off. The editor's gutter shows the same colours as the viewport's **Parts** mode.
- **Where it is off** — connected regions past the tolerance, *missing material* (the model is short of the target) or *excess material* (it overshoots), with the code nearest each. Click one to zoom there.
- **Map** — colour the target (or the model) by deviation: green within tolerance, yellow→red where the model is too small, cyan→blue where it is too big. Hover for the value.
- **Section** — cut target and model at a plane, read the outline and hole sizes (circles and rectangles are recognised), and **Copy as OpenSCAD** to paste the outline into `linear_extrude()`.
- **Parameters** — the customizer parameters of your file, as OpenSCAD itself reads them.
- **Notes** — press **Note** (or N) and click the part where something should change: the note is written into the code as a comment above the line that made that face (`// @note 3 at [x, y, z]: counterbore this`), so you or an agent can act on it, and a numbered pin shows where it is. What a click would pin to is lit up as you move — the face under the pointer, or, near an edge or a corner, the edge (drawn thick) or the corner (a dot) it snaps to, with the readout saying what it is ("round edge Ø6, axis Z at (10, 10), z = 5 · line 14 / 9"); once clicked it stays lit in the note's colour, as do the places of a note whose card is open — and the note is then on that edge or corner, written next to the code of the smaller face beside it, usually the feature (the hole rather than the plate). Alt-click pins a note on the target instead (it goes at the top of the file). Shift-click adds more places to the note being written (four edges, every hole) — or, with a note's card open, to that note — and they are written as one comment: above the line that makes them all when one does, else above the first place's code. The card stays open while you drag to turn the view (hold Shift and it lets clicks through to what is under it), and closes only with Enter (Shift+Enter is a new line) or its buttons. Each note has its own colour (from a palette that stays apart for colour-blind eyes), the same on all its places and in the agent's pictures; a question an agent pinned shows a "?" until you answer it in its card, and a done note turns grey; the Notes list marks them done, deletes them and clears the done ones. An edit is refused when the code changed since the last render, so it never lands on the wrong line.
- **Open…** keeps the file linked where the browser allows it (Chrome, Edge): **Save** writes back, and edits made on disk — by you in another editor or by an agent — load and render here automatically.

## Deploying

ScadDesigner is a static site, so a deployment is one container serving the build. The Docker build fetches the WebAssembly OpenSCAD engine and BOSL2, so the image needs nothing else:

```sh
docker build -t scad-designer .
docker run -d --name scad-designer -p 8080:80 --restart unless-stopped scad-designer
```

It is then at `http://<host>:8080/`. Members' browsers must be able to reach it, so a host on your local network is fine. Serve it at the root of its own host name or port (behind a reverse proxy, for example `https://scad.example.com/`): the build expects to sit at `/`, so a sub-path such as `/scad/` doesn't work yet. To connect it to a print-vault catalog, see the next section.

## Saving to a catalog

ScadDesigner can be installed as an app in a [print-vault](https://github.com/johann-su/3dp_proj_mgmt) catalog, so designs are saved there instead of to disk. It is one of print-vault's verified apps: an admin goes to **Settings → Apps → Add app → Verified**, chooses **Install** next to ScadDesigner, enters the address their copy is served from (a public one, or one on the local network such as `http://192.168.1.20:8080/`; only members' browsers need to reach it), and approves what it asks for:

- **Opens files** (required): `.scad` sources and `.3mf` meshes members open in it.
- **Creates models** (required): what you design from the Apps page becomes a model.
- **Saves versions** (optional): new versions of catalog files you opened, and source added next to a scan. Declined, ScadDesigner can still open them but saves only as new models.

The manifest is `public/print-vault-app.json`, with relative URLs. print-vault reads it from this repository's `main` branch and resolves it at the admin's address. A change pushed to `main` reaches catalogs as an update for their admins to approve, so keep `main` deployable. Each copy also serves the file itself, so a catalog can install a particular build (a development one whose URLs changed, say) by pasting that copy's address as a third-party app. Its `version` follows `package.json` (a test checks), so bump both when releasing. Without manifests, register it by hand:

| Field | Value |
|---|---|
| Start URL | `https://<your ScadDesigner>/#save={returnUrl}` |
| Open-a-file URL | `https://<your ScadDesigner>/#open={fileUrl}&save={returnUrl}` |
| Opens | `.scad, .3mf` |

Either way the address must match the deployment exactly (scheme, host and port), because the catalog lets only that origin read files and save.

- **Started from the catalog's Apps page:** your first **Save to catalog** asks for a title and creates a model. Later saves (the button, or Ctrl/Cmd+S) add versions to it. The top bar links to the model.
- **Opened from a `.scad` file:** the source loads into the editor, and saving makes a new version of that file (with **Saves versions**). **Save as…** puts it in a separate model instead.
- **Opened from a mesh** (a scan as a `.3mf`): it loads as the target, and the first save asks whether to add your source to that model or to start a new one. The mesh is never overwritten.

While a catalog is connected, **Save** in the file controls still writes to your computer. The connection lasts as long as the catalog's save link, 12 hours, and survives reloads of the tab. The links are taken out of the address bar when the page loads, because the save link is a credential. The client follows version 1 of print-vault's save-back contract (`src/core/catalog/`).

## Agents

### MCP: an agent working in ScadDesigner

An agent in an app on your computer connects through ScadDesigner's MCP server, which that app starts and which runs on your computer too: it needs a checkout of this repository on that computer (`npm install` once). Add it to the app — not to the server that hosts ScadDesigner — with the address you open ScadDesigner at, when it isn't served from this computer:

```sh
claude mcp add --scope user scad-designer -e SCAD_DESIGNER_ORIGINS=https://scad.example.com -- node /path/to/ScadDesigner/bin/scad-designer-mcp.mjs   # Claude Code
codex mcp add scad-designer --env SCAD_DESIGNER_ORIGINS=https://scad.example.com -- node /path/to/ScadDesigner/bin/scad-designer-mcp.mjs   # Codex
```

For Claude Desktop, add it under `mcpServers` in `claude_desktop_config.json` and restart it:

```json
{ "mcpServers": { "scad-designer": { "command": "node", "args": ["/path/to/ScadDesigner/bin/scad-designer-mcp.mjs"], "env": { "SCAD_DESIGNER_ORIGINS": "https://scad.example.com" } } } }
```

The server runs while the app does (in Claude Code, while a session is open). `bin/scad-designer-mcp.mjs` starts it with the checkout's own `tsx` and settings, from whatever folder the app starts it in.

Any app that runs MCP servers on your computer works the same way (LM Studio, Cursor, …). Apps that reach MCP servers from the provider's cloud — claude.ai in the browser, ChatGPT's connectors — can't connect: nothing here is reachable from outside, and ScadDesigner itself stays a static site.

- **With ScadDesigner open in a browser**, press **Connect agent** in the top bar, then **Connect**. The tab talks to the server directly at `127.0.0.1:7318` (`SCAD_DESIGNER_AGENT_PORT` changes it), wherever the app is served from, so nothing goes through the site. The agent's tools then run in that tab, on what you see: its renders show in your viewport, its edits land in your editor (and on disk for a linked file), and it sees the target you opened and the notes you pinned. The chip in the top bar shows what the agent is doing; the tab reconnects by itself, including after you fix the server's settings. The server lets in pages from this computer and from the addresses in `SCAD_DESIGNER_ORIGINS` only, and the panel shows the exact setting for the page you're on. Chrome may ask once whether the page may reach apps on this device; Safari may not allow it from an `https` page. Files the agent names by path (a mesh to open, an STL to export) are read and written by the server, only for the call that names them; `open_target` also takes a url.
- **Without a tab**, the tools run headless, with the native OpenSCAD on the machine (`OPENSCAD_BIN`, or `openscad` on the `PATH`) and the bundled BOSL2 (run `npm run fetch:openscad` once; `status` lists it under the engine's libraries).

`status` says which. The agent edits `.scad` files with its own file tools or with `read_file`/`edit_file`, and uses these:

| Tool | What it does |
|---|---|
| `open_target` | Open the mesh to recreate, optionally scaled, rotated, moved or placed on the bed. |
| `render` | Render a `.scad` file (and what it includes); returns diagnostics with lines, the surface each line made, and the notes in the code placed on the render. |
| `compare` | Deviation both ways, volume missing/excess, the worst parts by line, hotspots with the nearest code. |
| `view` | A picture: parts coloured by source line, deviation maps, the target as a ghost, numbered pins for notes; any view, zoomed to a region or a note; cut open at a plane, with the cut faces hatched per part and the outline at the cut drawn over them (`cut`). |
| `section` | Outlines at a plane as circles, rectangles and polygons (simplified to a point budget, corners kept), a picture, and the target's outline as OpenSCAD. |
| `inspect` | What is at a point of the model or the target: the face as a shape (plane, hole Ø…, boss Ø…) or the nearest edge or corner, the code that made it, the wall thickness behind it and the gap in front of it. |
| `trace` | What a line of code makes, or which line made the surface at a point. |
| `note` | Close a note as done (saying what was done) or ask a question pinned at a point, in the file or in code passed as source, for clients that can't edit files. |
| `read_file`, `edit_file`, `write_file` | The project's code for clients without file tools of their own: read with line numbers a page at a time (very long lines clipped), changed by exact replacement of text that was read (all edits or none) or written whole, each change followed by OpenSCAD's quick check (a parse-only run, about 0.05 s) with the lines of any errors. |
| `clearance` | The room between parts: the separate pieces of a render (print-in-place), the model and the target (a part made to fit a given one), or an assembly's top-level statements, each rendered on its own so overlapping parts don't merge. Per pair: the smallest gap, the overlap (volume, depth, extent), spots tighter than the fit with their code, a verdict, and a cut view of each. |
| `check_parameters` | The design rendered across its customizer parameters (each range at its ends, each option, each switch, all at min and max, a few mixes), saying which values fail, make the part come apart, leave the mesh open or change nothing, and which numbers have no range to check; `fdm: true` adds `check_print` on each. |
| `check_print` | For a part printed with filament (FDM), the basic checks: it fits the printer, nothing starts in mid-air, no overhang past 60° from vertical (where OrcaSlicer adds support; short bridges and small holes pass), no wall under two lines or skin under a layer, and whether the mesh is closed. Each problem comes with where it is and the code that made it; `view { issues: true }` tints them. The thresholds are checked against OrcaSlicer (`npm run check:slicer`). |
| `search`, `outline`, `find_symbol` | Lines by text or pattern; the includes, parameters, modules, functions and geometry of each file; where a module, function or variable is defined and used. |
| `guide` | The workflows below, for the model to read before a task. |
| `params`, `export_model`, `close_target`, `status` | Customizer parameters, STL export, forgetting the target, workspace state. |

`render { source }` takes the code itself, so a client that can't write files (claude.ai, an app) can still do the whole loop, editing that code with `edit_file`. The project the code tools work on is the file rendered last and its folder: they don't read or write outside it, write only `.scad` files, and change a file only when the agent has read it and it hasn't changed since (the person may be editing it in the app). They work the way AI coding tools do (exact-text replacement rather than line numbers or diffs, a read before an edit, the changed lines shown back, a check after every change) and take their outline and symbols from the parser the source tags use, rather than an OpenSCAD language server. Open the same `.scad` in the browser with **Open…** and it follows the agent's edits live.

### Workflows

An LLM connected over MCP gets no skill files, so the server hands out its workflows itself: each one in [skills/](skills/) is an MCP prompt the person can pick in their client (with what to do as its argument), a topic of the `guide` tool the model reads when it needs it, and a line in the server instructions pointing to it.

| Workflow | For |
|---|---|
| [design-part](skills/design-part/SKILL.md) | A new part from a description, or a design changed to new requirements, checked with sections and measurements. |
| [recreate-mesh](skills/recreate-mesh/SKILL.md) | A mesh (STL, 3MF, OBJ) as parametric OpenSCAD, compared until it matches. |
| [inspect-part](skills/inspect-part/SKILL.md) | Sizes, holes, walls and gaps of a part, and what changed between two meshes. |
| [work-on-notes](skills/work-on-notes/SKILL.md) | The notes the person pinned: see each one, change the code, check it at the place, close it or ask. |

`src/node/skills.test.ts` checks every tool call the workflows show against the tools' schemas, so a workflow can't teach a call that fails. Working on this repository in Claude Code, `.mcp.json` starts the server and `.claude/skills/` links the same workflows as skills.

### Notes in the code

To ask for a change at a place on the part, write a note as a comment next to the code that makes it. The agent reads it with its file tools, and `render` places it on the geometry:

```scad
difference() {
  cube([40, 20, 6]);
  // @note 1 at [34, 10, 3]: make this a counterbore for M4
  translate([30, 10, -1]) cylinder(d = 8, h = 8, $fn = 64);
}
translate([0, 0, 6]) cube([6, 20, 14]); // @note 2: round the top edge of this wall
```

- A note on its own line is about the statement right below it, children included; one at the end of a line is about the statement that starts on that line; one above a module definition is about everything the module makes. Anywhere else (above an assignment, before a closing brace) it is about no code and is found by its point.
- The head before the colon is optional: the number on the pin, `on target` for a note on the target mesh instead of the model, `on edge` or `on corner` for one on an edge or a corner (`on target edge` for both), and `at [x, y, z]` (mm) for the spot it was pinned to, which for an edge or a corner says which one. A note can be at several places, `at [x, y, z] [x, y, z] corner [x, y, z]`, each of the head's kind unless it names its own; each place is found again by its own point, and its pin reads 3.1, 3.2… while the note is open. The point picks the copy when the code makes several (a module used twice traces both copies to the same lines) and tells when the code has moved away from it.
- `render` returns each open note with the code it is about, its pin, the face under the pin read as a shape ("hole Ø8 × 6, axis Z at (30, 10)") — or the edge or corner with the faces that meet there and the code that made each — warnings, which notes are new since the last render, and the done ones. `view { notes: true }` pins every open note, `notes: [3, 5]` only those (a done one too, in grey), each with the face it is on tinted or its edge drawn in its colour as the app lights them; `focus: { note: 1 }` frames one and shows it alone.
- The agent closes a note as `// @done 1: <what was asked> — <what it did>`, with the `note` tool or by editing the file. Where it is unsure of something that has a place, it asks there: `// @ask 3 at [3, 10, 20]: 6 or 6.35 thick? Assuming 6.`, and the answer goes below as `// @answer 3: 6.35`. A note the person dismisses in the app is deleted from the code.
- Notes are as trustworthy as the file they are in: the agent is told to mention new ones and to work on them when you ask it to.

In the browser, **Note** writes these comments for you from a click on the part (see *Using it*); with the file linked, the agent sees a new note as soon as it is pinned.

### In the browser

`window.scadDesigner` drives the open workspace from the devtools console or browser automation (Chrome DevTools MCP, Playwright MCP): `state()`, `setSource(text)`, `render()`, `openTarget(url)`, `compare(tolerance)`, `show({ model, target, view })`, `selectLine(n)`. `state()` includes the catalog connection (its status, model and file, never the save link).

## How a face finds its code

Before rendering, the sources are rewritten so every call that makes geometry is wrapped in `color([r, g, b])` whose 24-bit colour *is* an id for that call. OpenSCAD's Manifold backend keeps per-triangle colours through `difference()`, `union()` and `intersection()` and writes them into the 3MF, so reading the triangle colours back gives triangle → call site. The rewrite never adds a line, so OpenSCAD's line numbers still match your code. What this means in practice:

- A hole's wall belongs to the cylinder that cut it.
- `linear_extrude`, `rotate_extrude`, `hull` and `minkowski` are traced as a whole (OpenSCAD drops the colours of their children).
- A module used twice puts the same id on both copies: tracing is per line of code, not per instance.
- Calls into libraries (BOSL2's `cuboid()`) are traced at your call; children attached to a library call trace to that call.
- Your own `color()` calls are ignored in the traced render (an outer colour would override the ids).
- A file that does not parse renders untraced; OpenSCAD's error is shown as usual.

Not there yet: `text()` in the WebAssembly engine (no fonts are mounted), multi-file projects in the browser (the MCP tools read includes from disk), edges on scans and on parts rounded all over (no crease to find them by), a live agent ↔ tab bridge beyond the linked file and `window.scadDesigner`.

## How an edge is found

OpenSCAD has no edges or vertices of its own: it writes triangles, whose edges include every diagonal of a flat face and every seam of a faceted cylinder. So they are recovered from the render (`src/core/analysis/topology.ts`): a face is a region the triangles form up to a crease sharper than 35°, an edge is where two faces meet, and a corner is where three or more do — a hole's rim is one round edge, a box has twelve straight ones. What this means in practice:

- A cylinder with 11 or more sides is round (one face, round rims); with 10 or fewer its sides are faces and the lines between them edges. OpenSCAD gives a small circle without `$fn` about 10 sides, so set `$fn` on holes you want to read as holes.
- An edge that is rounded off has no crease: the round is a face ("rounded edge R2 over 90°"), and a part rounded all over (a `minkowski()` with a sphere) is one face with no edges.
- A scan has no clean edges, only noise: snapping is off there and notes go on faces. It is told from a render or CAD export by its triangles: a tessellation has exactly coplanar neighbours on every flat face and flat strip, noise leaves practically none. So a filleted or lofted part still snaps.
- While placing a note, a face under the pointer is tinted, an edge is a line in a dark casing, a corner a dot, and the readout names which ("Face · line 44", "Edge round edge Ø6").

## Development

```sh
npm test          # unit tests; the OpenSCAD integration tests run when openscad is installed
npm run typecheck
npm run build
```

`src/core` is pure logic (parser, tagging, meshes, comparison, sections, rasteriser) with tests next to it; `src/engine` runs OpenSCAD (WebAssembly worker, HTTP, the render pipeline); `src/node` is the native engine, the render service and the MCP server; `src/workspace` is the agent-facing workspace both share; `src/app` is the React UI. Conventions are in [AGENTS.md](AGENTS.md).

## Licences

ScadDesigner is released under the [MIT License](LICENSE).

It uses software under other licences that is not part of this code:

- **OpenSCAD** (GPL-2.0-or-later). The WebAssembly build is downloaded by `npm run fetch:openscad` (or during the Docker build), served as a separate file, and run as a separate program in a worker with command-line arguments and files. The native one is whatever is installed. It is not in this repository. If you distribute a build that includes it (a public deployment, a Docker image), OpenSCAD's licence applies to that file: point to its source for the pinned snapshot (`scripts/fetch-openscad.mjs`).
- **BOSL2** (BSD-2-Clause), fetched the same way; its LICENSE is kept inside the bundled library archive.
- **Fonts**: Overpass and Overpass Mono (SIL OFL 1.1).
- **npm dependencies**: MIT (see `package-lock.json`). A production build bundles them, so a deployment should ship their notices too.
