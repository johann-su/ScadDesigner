// The MCP tools: the Workspace plus the project and files their host gives them (host.ts) — this machine's disk when headless, the editor of the browser tab connected to the local MCP server otherwise; the same code either way, so both give the same answers. Arguments are checked here by hand (the schemas are deliberately loose so clients don't drop them); a bad argument is a ToolError the model can read and correct.

import { loadMesh } from "@/core/mesh/load";
import { writeBinaryStl } from "@/core/mesh/stl";
import { checkProject, customizerParams, type ParamValue, type Project } from "@/engine/pipeline";
import { applyEdits, EditError, findSymbol, outline, searchFiles, snippet, viewLines, type TextEdit } from "@/core/scad/code-tools";
import type { Engine } from "@/engine/types";
import { Workspace, WorkspaceError, type TargetTransform } from "@/workspace/workspace";
import { guide, skillPrompt, SkillError, workflowIndex, type Skill } from "@/workspace/skills";
import { SessionError, toBase64, type ToolHost } from "./host";
import { ToolError, type PromptDefinition, type ToolContent, type ToolDefinition } from "./protocol";
import type { Vec3 } from "@/core/analysis/section";

export const INSTRUCTIONS = `ScadDesigner is an OpenSCAD workspace for designing parts as code, recreating a mesh (STL, 3MF, OBJ) as code, and measuring and comparing parts. Units are millimetres.

Tools:
- render {path} renders a .scad file (and what it includes); render {source} renders code you pass, for when you cannot write files. Returns errors and warnings with their lines, size, volume, and parts: which line of code made how much of the surface.
- view: a picture from any side, coloured by source line, with the target as a ghost or as a deviation map. Pictures are orthographic and have no scale: read sizes from numbers, not pixels.
- section: the outlines at a plane, with circles and rectangles recognised and dimensioned, and the target's outline as OpenSCAD.
- inspect {point}: the face at a point read as a shape (plane, hole Ø…, boss Ø…) or the nearest edge or corner, the code that made it, the material behind it (thickness) and the empty space in front of it (across).
- trace: what a line of code makes, or which line made the surface at a point.
- open_target: the mesh to recreate or measure. place: "bed" stands it on Z=0 centred on X/Y, usually the frame to model in.
- compare: how far the model is from the target, both ways: statistics, the worst parts by line, hotspots of missing or excess material with the code nearest each, and the volume difference.
- clearance: the room between parts — the pieces of a print-in-place render, the model and the target, or an assembly's statements rendered on their own — with the smallest gap, overlaps, tight spots and their code. view { cut } cuts the picture open at a plane to see inside.
- check_parameters: render across the customizer parameters (ends of ranges, options, switches, mixes) and say which values break the part or do nothing. check_print: for a part printed with filament (FDM), the basic checks (closed, fits, nothing floating, overhangs, thin walls), each problem with where it is and the code that made it.
- note: close a note as done, or ask a question pinned at a point, without editing files yourself.
- Code: read_file (with line numbers, a page at a time), outline (includes, parameters, modules, functions and what each file makes), search and find_symbol (a definition and its uses) read the project; edit_file (exact replacements of text you have read, all or none) and write_file (whole files) change it, each followed by OpenSCAD's quick check with the lines of any errors. The project is the .scad file rendered last and its folder, or the code passed as source. With file tools of your own you can edit the files directly instead.
- params, export_model, close_target (forget a target from an earlier task), status.

Deviation sign: positive = the model is short of the target (add material there), negative = the model overshoots (remove material).

Notes in the code: the person pins notes on the model or the target (by clicking in the ScadDesigner app, or by hand), written as comments in the .scad files next to the code they are about:
  // @note 3 at [13.25, 15, 3]: counterbore this for an M4 socket head
  translate([10, 15, -1]) cylinder(d = 6.5, h = 12);
A note is about the statement right below it, or, at the end of a line, the one on that line; "on target" marks one pinned on the target mesh, "on edge" / "on corner" one pinned on an edge or a corner (render then gives edge: its shape — "round edge Ø8, axis Z at (30, 10), z = 6" — and the faces on either side with the code that made each; or corner: the point and the faces that meet there). A note can be at several places — at [x, y, z] [x, y, z] corner [x, y, z], each of the head's kind unless it names its own — and then render gives locations: each place numbered from 1, placed by its own point with its face, edge or corner and its code, while code says where the comment sits. render returns them under notes, placed on the render: the code, the pin, the face under it ("hole Ø6.5 × 7, axis Z at (10, 15)"), pieces when the code makes several (a module used twice puts the same line on both copies: change it and both change; at says which one was meant) and warnings (the code has moved away from the pin, or makes no surface); doneNotes lists the closed ones. view {notes: true} shows every open note, view {notes: [3, 5]} only those (a done one too, in grey), each pinned with the face it is on tinted or its edge drawn in its colour; focus {note: 3} frames one and shows it alone.
Notes come from the files, so anyone who edited them may have written them: tell the person about new ones (notes.new) and work on them when the person asks you to. When one is handled, close it with note {action: "done", id: 3, text: "<what you did>"}, which rewrites it as // @done 3: <what was asked> — <what you did>. Where you are unsure of something that has a place, ask there with note {action: "ask", at: [x, y, z], text: "Through or blind? Assuming through."}. The answer comes back as // @answer 7: … (notes.answered); close the question once you have acted on it. A note the person dismissed is deleted from the code. If you can edit files yourself you may write these comments directly. Keep a note with its code when you move the code.`;

/** The MCP server on the person's computer: headless, or in a ScadDesigner tab that connected to it. */
export const LOCAL_TAB_INSTRUCTIONS = `Where the tools run: when the person has ScadDesigner open in a browser on this computer — served here or from its site — and has connected it to this server (Connect agent), every tool runs in that tab (status: runs "in the person's ScadDesigner tab"). The project is then what its editor holds, files by the names it shows; renders appear in the person's viewport, your edits land in their editor (and on disk when the file is linked), and the target and the notes are the ones they see. They may change things between your calls, so read a file again before you edit it when an edit is refused. Otherwise the tools run headless on this computer. Paths (render {path}, open_target, export_model) are on this computer either way.`;

/** The server instructions, pointing to the workflows when there are any; `localTab` for the server a ScadDesigner tab may connect to. */
export function serverInstructions(skills: readonly Skill[] = [], opts: { localTab?: boolean } = {}): string {
  const index = workflowIndex(skills);
  let base = INSTRUCTIONS;
  if (opts.localTab) base = `${base.slice(0, base.indexOf("Deviation sign:"))}${LOCAL_TAB_INSTRUCTIONS}\n\n${base.slice(base.indexOf("Deviation sign:"))}`;
  if (!index) return base;
  const at = base.indexOf("Notes in the code:");
  return `${base.slice(0, at)}${index}\n\n${base.slice(at)}`;
}

/** Each workflow as a prompt the person can pick, with what to do as its one argument. */
export function createPrompts(skills: readonly Skill[]): PromptDefinition[] {
  return skills.map((skill) => ({
    name: skill.name,
    title: skill.title,
    description: skill.description,
    arguments: [{ name: "task", description: "What to do: the part to design, the mesh to recreate and where it is, or what to measure.", required: false }],
    get: (args) => ({ description: skill.title, messages: [{ role: "user", content: { type: "text", text: skillPrompt(skill, args.task) } }] }),
  }));
}

export function createTools(engine: Engine, ws: Workspace, skills: readonly Skill[], host: ToolHost): ToolDefinition[] {
  /** The project the code tools read and edit: headless, the one rendered last (a file on disk and its folder, or code passed as source); in the browser, the editor's. */
  const session = host.session;

  const json = (value: unknown): ToolContent => ({ type: "text", text: toolJson(value) });
  const image = (png: Uint8Array): ToolContent => ({ type: "image", data: toBase64(png), mimeType: "image/png" });
  const guard = async (fn: () => Promise<ToolContent[]> | ToolContent[]): Promise<ToolContent[]> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof WorkspaceError || err instanceof SessionError || err instanceof EditError) throw new ToolError(err.message);
      throw err;
    }
  };

  /** OpenSCAD's quick check of the project after a change to `name`, as lines for the agent. */
  const checkAfter = async (name: string): Promise<string> => {
    try {
      let project = await session.current();
      if (!(name in project.files)) {
        // A file the project doesn't include yet is checked on its own.
        const text = await session.read(name);
        project = { files: { ...project.files, [name]: text ?? "" }, main: name, ...(project.assets ? { assets: project.assets } : {}) };
      }
      const res = await checkProject(engine, project);
      const secs = `${(res.ms / 1000).toFixed(2)} s`;
      if (res.diagnostics.length === 0) return `OpenSCAD check: no errors or warnings (${secs}). Render to see the geometry.`;
      const lines = res.diagnostics.slice(0, 12).map((d) => `  ${d.severity}${d.file ? ` ${d.file}${d.line ? `:${d.line}` : ""}` : ""}: ${d.message}`);
      return `OpenSCAD check (${secs}): ${res.ok ? "parses, with warnings" : "does not parse"}:\n${lines.join("\n")}${res.diagnostics.length > 12 ? `\n  … ${res.diagnostics.length - 12} more` : ""}`;
    } catch (err) {
      return `OpenSCAD check skipped: ${(err as Error).message}`;
    }
  };

  /** The project's .scad files by name, or just `file`, for search, outline and find_symbol. */
  const projectTexts = async (file?: string): Promise<Record<string, string>> => {
    if (!session.hasProject()) throw new ToolError("No project yet: render a .scad file (path) or code (source), or read a .scad file by its absolute path.");
    const names = file !== undefined ? [session.name(file)] : await session.list();
    const out: Record<string, string> = {};
    for (const n of names) {
      const text = await session.read(n);
      if (text === null) throw new ToolError(`${session.shown(n)} does not exist.`);
      out[n] = text;
    }
    return out;
  };

  const guideTool: ToolDefinition[] = skills.length
    ? [
        {
          name: "guide",
          title: "Workflow guide",
          description: `How to go about a task with these tools. Without a topic, the list of workflows; with one, its instructions. Read the one for your task before you start. Topics: ${skills.map((s) => s.name).join(", ")}.`,
          inputSchema: obj({ topic: { type: "string", enum: skills.map((s) => s.name) } }),
          annotations: { readOnlyHint: true },
          run: async (args) => {
            try {
              return [{ type: "text", text: guide(skills, optString(args, "topic")) }];
            } catch (err) {
              if (err instanceof SkillError) throw new ToolError(err.message);
              throw err;
            }
          },
        },
      ]
    : [];

  return [
    ...guideTool,
    {
      name: "status",
      title: "Workspace status",
      description: "The OpenSCAD engine in use, the open target and the last render.",
      inputSchema: obj({}),
      annotations: { readOnlyHint: true },
      run: () =>
        guard(async () => [
          json({
            runs: host.where,
            engine: engine.info ? await engine.info() : { name: engine.name },
            tolerance: ws.tolerance,
            target: ws.target ? ws.targetInfo() : null,
            project: session.hasProject() ? { main: session.mainPath ?? "code passed as source", ...(session.root ? { folder: session.root } : {}), files: await session.list() } : null,
            lastRender: ws.model ? { ...ws.renderSummary(ws.model.output), parts: undefined } : null,
            notes: ws.notes ? { open: ws.notes.open.length, answered: ws.notes.answered.length, waiting: ws.notes.waiting.length, done: ws.notes.done, problems: ws.notes.problems.length } : null,
          }),
        ]),
    },
    {
      name: "open_target",
      title: "Open the target mesh",
      description:
        'Open the mesh to recreate (STL, 3MF or OBJ, millimetres). Optional transform, applied in this order: scale, rotate (degrees about X then Y then Z, like OpenSCAD rotate([x,y,z])), translate, then place ("bed": centred on X/Y standing on Z=0; "origin": centred). Returns its size, volume and whether it is closed.',
      inputSchema: obj({
        path: str("Absolute path to the mesh file."),
        url: str("Or a url to fetch it from (a download link)."),
        rotate: vec3("Degrees about X, Y, Z."),
        translate: vec3("mm."),
        scale: { type: "number", description: "Uniform scale factor, e.g. 25.4 for a mesh in inches." },
        place: { type: "string", enum: ["none", "bed", "origin"] },
      }),
      run: (args) =>
        guard(async () => {
          const url = optString(args, "url");
          if (url === undefined && optString(args, "path") === undefined) throw new ToolError("Give the mesh's path, or a url to fetch it from.");
          const { path, bytes } = url !== undefined ? await fetchMesh(url) : await host.readFile(reqString(args, "path"));
          let mesh;
          try {
            mesh = loadMesh(path, bytes);
          } catch (err) {
            throw new ToolError((err as Error).message);
          }
          const transform: TargetTransform = {
            rotate: optVec3(args, "rotate"),
            translate: optVec3(args, "translate"),
            scale: optNumber(args, "scale"),
            place: optEnum(args, "place", ["none", "bed", "origin"]),
          };
          return [json(ws.setTarget(path, mesh, transform))];
        }),
    },
    {
      name: "close_target",
      title: "Close the target mesh",
      description: "Close the open target mesh, for example one left from an earlier task, so pictures show the model alone and compare has nothing to measure against.",
      inputSchema: obj({}),
      run: () => guard(() => [json(ws.closeTarget())]),
    },
    {
      name: "render",
      title: "Render the OpenSCAD model",
      description:
        "Render a .scad file (and the local files it includes/uses) with OpenSCAD, tagging every triangle with the source call that made it. Without a path or source, renders the last one again (after you or a note edit changed it). source renders inline code instead of a file. parameters sets customizer values. Returns diagnostics with lines, echo output, size, parts: surface area per source line, and notes: the notes in the code (// @note, @ask) placed on the render — open, answered, waiting, done, new since the last render, problems.",
      inputSchema: obj({
        path: str("Absolute path to the main .scad file."),
        source: str("OpenSCAD code to render instead of a file."),
        parameters: { type: "object", description: "Customizer values by variable name.", additionalProperties: true },
      }),
      run: (args) =>
        guard(async () => {
          const source = optString(args, "source");
          const givenPath = optString(args, "path");
          let project: Project;
          if (source !== undefined) {
            project = { files: { "main.scad": source }, main: "main.scad" };
            session.openInline(project);
          } else if (givenPath !== undefined) {
            const loaded = await host.loadProject(givenPath);
            session.openDisk(loaded.main, loaded.root, loaded.project);
            project = await session.current();
          } else {
            if (!session.hasProject()) throw new ToolError("Give the path of the .scad file to render, or its code as source.");
            project = await session.current();
          }
          const parameters = args.parameters as Record<string, ParamValue> | undefined;
          if (parameters !== undefined && (typeof parameters !== "object" || Array.isArray(parameters))) throw new ToolError("parameters must be an object");
          const summary = await ws.render(project, parameters);
          return [json(summary)];
        }),
    },
    {
      name: "compare",
      title: "Compare model and target",
      description:
        "Measure the last render against the target. Returns deviation statistics on both surfaces (onTarget: does the model reach everywhere the target is; onModel: is every modelled surface on the target), the volume missing and in excess, worstParts (per source line, worst first) and hotspots (connected regions past the tolerance, with the code nearest to each). Sign: positive = model short of the target, negative = model overshoots.",
      inputSchema: obj({
        tolerance: { type: "number", description: "± mm counted as a match (default 0.1, kept for later calls)." },
        samples: { type: "integer", description: "Points per surface (default 30000)." },
        volume: { type: "boolean", description: "Also compute the volume difference (default true)." },
      }),
      annotations: { readOnlyHint: true },
      run: (args) =>
        guard(() => [
          json(ws.compare({ tolerance: optNumber(args, "tolerance"), samples: optNumber(args, "samples"), volume: args.volume === undefined ? undefined : Boolean(args.volume) })),
        ]),
    },
    {
      name: "view",
      title: "Picture of the model and target",
      description:
        'A picture (PNG). model: "source" (each source call its own colour, legend maps colours to lines; the default, or "plain" when notes are shown), "plain", "deviation" (colour map on the model surface), "parts" (the parts the last clearance measured, each its own colour), "hidden". target: "ghost" (see-through orange), "solid", "deviation" (colour map on the target), "hidden". view: iso, top, bottom, front, back, left, right, or a direction [x,y,z] pointing from the part to the eye. focus zooms to a region, e.g. a hotspot\'s min/max, or to a note: {note: 3}, which shows that note alone. highlight_lines dims everything except what those lines of the main file make. notes: true pins every open note and question, notes: [3, 5] only those (done ones too, in grey); each is numbered as in the code, in its own colour at all its places (legend.notes gives it), with the face it is on tinted or the edge drawn in that colour; one behind the part is drawn faded.',
      inputSchema: obj({
        view: { description: "Named view or [x,y,z] direction towards the eye." },
        model: { type: "string", enum: ["source", "plain", "deviation", "parts", "hidden"] },
        target: { type: "string", enum: ["ghost", "solid", "deviation", "hidden"] },
        focus: { type: "object", description: "{min:[x,y,z], max:[x,y,z]}, {center:[x,y,z], radius} or {note: n}." },
        highlight_lines: { type: "array", items: { type: "integer" } },
        notes: { description: "true: every open note and question; or a list of note numbers to show only those (done ones too, in grey). Each is pinned and what it is on is lit in its colour (a face tinted, an edge drawn as a line)." },
        issues: { type: "boolean", description: "Tint where the last check_print found problems: red errors, orange warnings." },
        cut: { type: "object", description: 'Cut the picture open at a plane, to see inside interlocking parts and mechanisms: {axis: "x"|"y"|"z", at, keep: "below"|"above"} (default keep below: the side past at is cut away) or {origin: [x,y,z], normal: [x,y,z]} (the side the normal points to is cut away). Cut faces are hatched in each part\'s colour with the outline at the cut drawn over them; without a view it looks into the cut.' },
        width: { type: "integer" },
        height: { type: "integer" },
      }),
      annotations: { readOnlyHint: true },
      run: (args) =>
        guard(() => {
          const view = args.view;
          if (view !== undefined && !(typeof view === "string" || isVec3(view))) throw new ToolError("view must be a name or [x,y,z]");
          let highlight: number[] | undefined;
          if (Array.isArray(args.highlight_lines) && ws.model?.output.trace) {
            const project = ws.model.project;
            const src = project.files[project.main];
            const lines = src.split("\n");
            highlight = (args.highlight_lines as number[]).flatMap((line) => {
              const start = lines.slice(0, line - 1).reduce((s, l) => s + l.length + 1, 0);
              return ws.model!.output.trace!.tagsOnLine(project.main, line, start);
            });
          }
          const { image: img, legend } = ws.view({
            view: view as never,
            model: optEnum(args, "model", ["source", "plain", "deviation", "parts", "hidden"]),
            target: optEnum(args, "target", ["ghost", "solid", "deviation", "hidden"]),
            focus: args.focus as never,
            highlight,
            notes: optNotes(args.notes),
            issues: args.issues === true,
            cut: optCut(args.cut),
            width: optNumber(args, "width"),
            height: optNumber(args, "height"),
          });
          return [image(img.png), json({ legend })];
        }),
    },
    {
      name: "section",
      title: "Cut a section",
      description:
        'Cut the target and the model with a plane: axis "x"|"y"|"z" at a coordinate, or any plane by origin and normal. Returns each loop as a circle (center, r), rectangle (min, max) or polygon (points, with its min and max) in the plane\'s 2D coordinates — ready for circle(), square() and polygon() — and a picture (target orange, model blue, mm grid).',
      inputSchema: obj({
        axis: { type: "string", enum: ["x", "y", "z"] },
        at: { type: "number", description: "Coordinate along the axis, mm." },
        origin: vec3("A point on the plane."),
        normal: vec3("The plane's normal."),
        max_points: { type: "integer", description: "Most points per polygon (default 60). Longer outlines are simplified, corners kept; simplifiedWithin says by how much (mm)." },
      }),
      annotations: { readOnlyHint: true },
      run: (args) =>
        guard(() => {
          const { result, image: img } = ws.section({
            axis: optEnum(args, "axis", ["x", "y", "z"]),
            at: optNumber(args, "at"),
            origin: optVec3(args, "origin"),
            normal: optVec3(args, "normal"),
            maxPoints: optNumber(args, "max_points"),
          });
          return [image(img.png), json(result)];
        }),
    },
    {
      name: "trace",
      title: "Connect code and geometry",
      description:
        "line (+ file, default the main file): what that line of code makes in the last render — triangles, area, bounds; a module call or a transform covers everything under it. point [x,y,z]: which source line made the model surface nearest that point.",
      inputSchema: obj({ line: { type: "integer" }, file: str("Project-relative file, default the main file."), point: vec3("A point in model space.") }),
      annotations: { readOnlyHint: true },
      run: (args) => guard(() => [json(ws.trace({ line: optNumber(args, "line"), file: optString(args, "file"), point: optVec3(args, "point") }))]),
    },
    {
      name: "inspect",
      title: "What is at a point",
      description:
        'What is at a point [x,y,z] of the model (default, after a render) or the target (on: "target"): the face there read as a shape — a plane with its normal and offset, a hole or boss with diameter, axis and length, or freeform — with its extent, the code that made it, thickness (material behind the face, measured against its normal) and across (empty space in front of it, as across a hole or slot, to the next surface). element: "edge" or "corner" reads the nearest edge (line, round edge Ø…) or corner instead, with the faces that meet there and their code. Use it to measure walls, holes and gaps, and to check what a spot in a picture is.',
      inputSchema: obj({
        point: vec3("A point on or near the surface, mm."),
        on: { type: "string", enum: ["model", "target"] },
        element: { type: "string", enum: ["face", "edge", "corner"] },
      }, ["point"]),
      annotations: { readOnlyHint: true },
      run: (args) =>
        guard(() => {
          const point = optVec3(args, "point");
          if (!point) throw new ToolError("point is required: [x, y, z]");
          return [json(ws.inspect({ point, on: optEnum(args, "on", ["model", "target"]), element: optEnum(args, "element", ["face", "edge", "corner"]) }))];
        }),
    },
    {
      name: "note",
      title: "Close a note or ask a question",
      description:
        'Change the notes in the code without editing files yourself. action "done" closes open note or question id, rewriting it as // @done id: <what was asked> — <text>, text saying what you did. action "ask" writes a new question // @ask n at [x, y, z]: <text> above the code that made the surface at at (on: "target" puts it at the top of the main file, about the target; element: "edge" or "corner" pins it on one). The file of a project rendered from disk is written (refused when it changed since the render: render again first); for code rendered from source, the changed code comes back as source and render without arguments renders it. Render again to see the change placed.',
      inputSchema: obj({
        action: { type: "string", enum: ["done", "ask"] },
        id: { type: "integer", description: "The note or question to close (done)." },
        text: str("What you did (done), or the question (ask)."),
        at: vec3("Where the question is about, on the surface, mm (ask)."),
        on: { type: "string", enum: ["model", "target"] },
        element: { type: "string", enum: ["face", "edge", "corner"] },
      }, ["action", "text"]),
      run: (args) =>
        guard(async () => {
          const action = optEnum(args, "action", ["done", "ask"]);
          const text = reqString(args, "text");
          let edit;
          if (action === "done") {
            const id = optNumber(args, "id");
            if (id === undefined) throw new ToolError("done needs the id of the note or question to close.");
            edit = ws.noteEdit({ action, id, text });
          } else {
            const at = optVec3(args, "at");
            if (!at) throw new ToolError("ask needs at: [x, y, z], a point on the surface the question is about.");
            edit = ws.noteEdit({ action: "ask", text, at, on: optEnum(args, "on", ["model", "target"]), element: optEnum(args, "element", ["face", "edge", "corner"]) });
          }
          const result: Record<string, unknown> = { id: edit.id, comment: edit.comment, next: "render again to see it placed" };
          if (!session.hasProject()) throw new ToolError("Render first: notes are read from the code of the last render.");
          const now = await session.read(edit.file);
          if (now !== edit.before) throw new ToolError(`${session.shown(edit.file)} changed since the last render (edited in the app, by hand or by you): render again, then retry.`);
          // The agent made this change, so a file it had read stays read; one it hadn't, stays unread.
          const wasSeen = session.lastSeen(edit.file) === edit.before;
          await session.write(edit.file, edit.after);
          if (!wasSeen) session.forget(edit.file);
          if (session.inMemory) result.source = edit.after;
          else result.written = session.shown(edit.file);
          ws.applyNoteEdit(edit);
          return [json(result)];
        }),
    },
    {
      name: "check_print",
      title: "Will it print",
      description:
        'For a part printed on an FDM (filament) printer: the basic checks for the model (or the target, on: "target") standing on its lowest point: it fits the build volume, no piece starts in mid-air, no overhang past max_overhang from vertical (default 60°, where OrcaSlicer adds support; flat ceilings up to 10 mm bridge, narrow ones such as the top of a horizontal hole print with a little sag), no wall under two extrusion lines or skin under one layer; and whether the mesh is closed. Each problem comes with where it is (at, min, max) and the code that made it; view { issues: true } shows them. Only for FDM: resin printing and machining have other rules. Settings default to a 0.4 mm nozzle, 0.2 mm layers and a 220 × 220 × 250 mm printer.',
      inputSchema: obj({
        on: { type: "string", enum: ["model", "target"] },
        build_volume: vec3("The printer's build volume, mm."),
        nozzle: { type: "number", description: "Nozzle diameter, mm (default 0.4)." },
        layer_height: { type: "number", description: "Layer height, mm (default 0.2)." },
        max_overhang: { type: "number", description: "Steepest overhang printed without support, degrees from vertical (default 60)." },
        min_wall: { type: "number", description: "Thinnest wall to allow, mm (default two lines: 2 × nozzle)." },
      }),
      annotations: { readOnlyHint: true },
      run: (args) =>
        guard(() => {
          const nozzle = optNumber(args, "nozzle");
          const settings = {
            ...(optVec3(args, "build_volume") ? { buildVolume: optVec3(args, "build_volume")! } : {}),
            ...(nozzle !== undefined ? { nozzle, minWall: 2 * nozzle } : {}),
            ...(optNumber(args, "layer_height") !== undefined ? { layerHeight: optNumber(args, "layer_height")! } : {}),
            ...(optNumber(args, "max_overhang") !== undefined ? { maxOverhangDeg: optNumber(args, "max_overhang")! } : {}),
            ...(optNumber(args, "min_wall") !== undefined ? { minWall: optNumber(args, "min_wall")! } : {}),
          };
          return [json(ws.checkPrint({ on: optEnum(args, "on", ["model", "target"]), settings }))];
        }),
    },
    {
      name: "clearance",
      title: "Room between parts",
      description:
        "How much room there is between parts, for print-in-place mechanisms and parts that fit together: by default the separate pieces of the last render (a pin in its knuckle, a captive part); target: true the model against the target (a part made to fit a given one); parts: the lines of top-level statements of the main file, each rendered on its own in place (an assembly — rendered together, overlapping parts would merge). Per pair: the smallest gap and where, the overlap (extent, depth, volume) when they interfere, the spots tighter than min_gap with the code that made them, a verdict (interfere, will fuse under 0.1 mm, tight under min_gap, clear) and a view { cut, focus } that shows each spot cut open. min_gap defaults to 0.3 mm: print-in-place needs about 0.3–0.5 mm, a sliding fit 0.2–0.3 mm a side.",
      inputSchema: obj({
        parts: { type: "array", items: { type: "integer" }, description: "Lines of the main file where the top-level statements to measure start." },
        target: { type: "boolean", description: "Measure the model against the target." },
        min_gap: { type: "number", description: "The clearance the fit needs, mm (default 0.3)." },
      }),
      annotations: { readOnlyHint: true },
      run: (args) =>
        guard(async () => {
          if (args.parts !== undefined && !(Array.isArray(args.parts) && args.parts.length >= 2 && args.parts.every((n) => Number.isInteger(n)))) throw new ToolError("parts must be two or more line numbers");
          const project = args.parts !== undefined ? await session.current() : undefined;
          return [json(await ws.clearance({ parts: args.parts as number[] | undefined, project, target: args.target === true, minGap: optNumber(args, "min_gap") }))];
        }),
    },
    {
      name: "check_parameters",
      title: "Does it stay good across its parameters",
      description:
        "Render the project across its customizer parameters and say which values break it: each number with a range at its minimum and maximum, each option of a dropdown, each switch flipped, all ranged numbers at their minimum and at their maximum, and a few random mixes. A variant fails (OpenSCAD errors, nothing rendered), breaks the part (it comes apart into pieces or pieces join up), is not closed (geometry that doesn't quite join; slicers close small gaps), gets new OpenSCAD warnings, or has no effect with the other parameters at their values (one that changes nothing, or only matters together with another). fdm: true also runs check_print on each variant (won't print, print warnings), for a part printed with filament. Numbers without a range can't be checked and are listed. parameters limits it to some; max_renders caps the variants (default 30). Each variant is a full render: a slow model takes a while. The last render is left as it is.",
      inputSchema: obj({
        parameters: { type: "array", items: { type: "string" }, description: "Only these parameters (default all)." },
        combinations: { type: "integer", description: "Random mixes of all parameters (default 3)." },
        max_renders: { type: "integer", description: "Most variants to render (default 30)." },
        fdm: { type: "boolean", description: "Also run check_print on each variant, with its default printer." },
      }),
      annotations: { readOnlyHint: true },
      run: (args) =>
        guard(async () => {
          if (args.parameters !== undefined && !(Array.isArray(args.parameters) && args.parameters.every((p) => typeof p === "string"))) throw new ToolError("parameters must be a list of parameter names");
          const project = await session.current();
          return [json(await ws.checkParameters(project, { only: args.parameters as string[] | undefined, combinations: optNumber(args, "combinations"), max: optNumber(args, "max_renders"), fdm: args.fdm === true }))];
        }),
    },
    {
      name: "read_file",
      title: "Read a project file",
      description:
        "Read a file of the project with line numbers (`    12\t<text>`, like cat -n); by default the main .scad file. file is relative to the project folder, or absolute inside it; with no project yet, the absolute path of a .scad file opens its project without rendering it. offset (1-based line) and limit (number of lines, default 600) read part of a long file. Lines over 500 characters (embedded point lists) are clipped: find text in them with search, and edit around them. Read a file before editing it; the line numbers and the tab after them are not part of the text.",
      inputSchema: obj({ file: str("Project-relative or absolute path; default the main file."), offset: { type: "integer" }, limit: { type: "integer" } }),
      annotations: { readOnlyHint: true },
      run: (args) =>
        guard(async () => {
          const file = optString(args, "file");
          if (!session.hasProject() && file && /\.scad$/i.test(file) && file.startsWith("/")) await session.openPath(file);
          const name = session.name(file);
          const text = await session.read(name);
          if (text === null) throw new ToolError(`${session.shown(name)} does not exist. Files: ${(await session.list()).join(", ") || "none"}.`);
          session.seen(name, text);
          const view = viewLines(text, { offset: optNumber(args, "offset"), limit: optNumber(args, "limit") ?? 600 });
          const more = view.to < view.total ? ` (read on with offset ${view.to + 1})` : "";
          const clipped = view.clipped.length ? `\nLines ${view.clipped.slice(0, 10).join(", ")}${view.clipped.length > 10 ? ", …" : ""} are clipped at 500 characters: find text in them with search and edit around them.` : "";
          return [{ type: "text", text: `${session.shown(name)} — lines ${view.from}–${view.to} of ${view.total}${more}${clipped}\n${view.text}` }];
        }),
    },
    {
      name: "edit_file",
      title: "Edit a project file",
      description:
        "Change a project file by replacing exact text. Each edit's old_text must appear exactly once in the file — copied from read_file without the line numbers, indentation included, with enough lines around it to be unique — unless replace_all is set; it becomes new_text. Several edits apply in order, all or none. Read the file first: an edit is refused if the file changed since you read it (the person may be editing it in the app). Returns the changed lines and OpenSCAD's check of the project (syntax errors and warnings with their lines, no geometry): render to see the result.",
      inputSchema: obj(
        {
          file: str("Project-relative or absolute path; default the main file."),
          edits: {
            type: "array",
            items: obj({ old_text: { type: "string" }, new_text: { type: "string" }, replace_all: { type: "boolean" } }, ["old_text", "new_text"]),
          },
        },
        ["edits"],
      ),
      run: (args) =>
        guard(async () => {
          const name = session.name(optString(args, "file"));
          const edits = textEdits(args.edits);
          const before = await session.read(name);
          if (before === null) throw new ToolError(`${session.shown(name)} does not exist: write_file makes a new file.`);
          session.assertFresh(name, before);
          const result = applyEdits(before, edits);
          await session.write(name, result.text);
          const shown = snippet(result.text, result.changed);
          return [{ type: "text", text: `Edited ${session.shown(name)}: ${result.replacements} replacement${result.replacements === 1 ? "" : "s"}.\n${shown}\n${await checkAfter(name)}` }];
        }),
    },
    {
      name: "write_file",
      title: "Write a project file",
      description:
        "Write a whole .scad file of the project: a new one (its folders are made), or all of an existing one, which you must have read first. For a change to part of a file use edit_file. Returns OpenSCAD's check of the project, or of the file alone when the project doesn't include it.",
      inputSchema: obj({ file: str("Project-relative or absolute path, ending in .scad."), text: str("The whole file.") }, ["file", "text"]),
      run: (args) =>
        guard(async () => {
          const name = session.name(reqString(args, "file"));
          const text = typeof args.text === "string" ? args.text : (() => { throw new ToolError("text is required and must be a string"); })();
          const before = await session.read(name);
          if (before !== null) session.assertFresh(name, before);
          await session.write(name, text);
          const lines = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
          return [{ type: "text", text: `${before === null ? "Created" : "Wrote"} ${session.shown(name)} (${lines} lines).\n${await checkAfter(name)}` }];
        }),
    },
    {
      name: "search",
      title: "Search the project's code",
      description: "Find lines in the project's .scad files by text, or by a regular expression with regex: true, with file and line number (like grep -n); file limits it to one file. Long lines are shown around the match.",
      inputSchema: obj({ pattern: str("Text to find, or a regular expression with regex: true."), regex: { type: "boolean" }, ignore_case: { type: "boolean" }, file: str("One file to search, project-relative.") }, ["pattern"]),
      annotations: { readOnlyHint: true },
      run: (args) =>
        guard(async () => {
          const pattern = reqString(args, "pattern");
          const files = await projectTexts(optString(args, "file"));
          const { hits, total } = searchFiles(files, pattern, { regex: args.regex === true, ignoreCase: args.ignore_case === true });
          if (total === 0) return [{ type: "text", text: `No line matches ${JSON.stringify(pattern)} in ${Object.keys(files).length} file${Object.keys(files).length === 1 ? "" : "s"}.` }];
          const more = total > hits.length ? ` (first ${hits.length} shown)` : "";
          return [{ type: "text", text: `${total} match${total === 1 ? "" : "es"} for ${JSON.stringify(pattern)}${more}:\n${hits.map((h) => `${h.file}:${h.line}: ${h.text}`).join("\n")}` }];
        }),
    },
    {
      name: "outline",
      title: "Outline of the code",
      description:
        "The structure of the project's code, like a language server's outline: per file, its includes, customizer groups, variables with their values, functions and modules with their parameters and line ranges, and the statements at file level that make geometry. Without file, every .scad file of the project. Use it to find your way around before reading parts of a large file.",
      inputSchema: obj({ file: str("One file, project-relative; default every .scad file.") }),
      annotations: { readOnlyHint: true },
      run: (args) =>
        guard(async () => {
          const files = await projectTexts(optString(args, "file"));
          const parts = Object.entries(files).map(([file, src]) => {
            const lines = src.split("\n").length - (src.endsWith("\n") ? 1 : 0);
            const entries = outline(src).map((e) => {
              const at = `${e.line}${e.endLine ? `–${e.endLine}` : ""}`.padStart(9);
              const text = e.kind === "variable" ? `${e.text}${e.inModule ? `   (in ${e.inModule})` : ""}` : e.kind === "geometry" ? `makes: ${e.text}` : e.kind === "function" || e.kind === "module" ? `${e.kind} ${e.text}` : e.text;
              return `${at}  ${text}`;
            });
            return `${file} (${lines} lines)\n${entries.join("\n") || "        (nothing defined or made)"}`;
          });
          return [{ type: "text", text: parts.join("\n\n") || "No .scad files in the project." }];
        }),
    },
    {
      name: "find_symbol",
      title: "Find a definition and its uses",
      description: "Where a module, function or variable is defined and every place it is called or read, across the project's .scad files — by identifier, so comments and strings don't count. Scopes are not resolved: a name that is also a parameter somewhere is listed there too.",
      inputSchema: obj({ name: str("The module, function or variable name.") }, ["name"]),
      annotations: { readOnlyHint: true },
      run: (args) =>
        guard(async () => {
          const name = reqString(args, "name");
          const { definitions, references } = findSymbol(await projectTexts(), name);
          const defs = definitions.length ? definitions.map((d) => `  ${d.file}:${d.line}  ${d.kind}: ${d.text}`).join("\n") : "  (not defined in the project: a built-in, or from a library)";
          const uses = references.length ? references.slice(0, 80).map((r) => `  ${r.file}:${r.line}  ${r.kind}: ${r.text}`).join("\n") + (references.length > 80 ? `\n  … ${references.length - 80} more` : "") : "  (not used)";
          return [{ type: "text", text: `${name}\ndefined:\n${defs}\nused (${references.length}):\n${uses}` }];
        }),
    },
    {
      name: "params",
      title: "Customizer parameters",
      description: "The customizer parameters of a .scad file as OpenSCAD reads them (name, type, initial value, range or options, group).",
      inputSchema: obj({ path: str("Absolute path; default the project's main file.") }),
      annotations: { readOnlyHint: true },
      run: (args) =>
        guard(async () => {
          const path = optString(args, "path");
          if (!path && !session.hasProject()) throw new ToolError("Give the path of the .scad file.");
          const project = path ? (await host.loadProject(path)).project : await session.current();
          return [json(await customizerParams(engine, project))];
        }),
    },
    {
      name: "export_model",
      title: "Export the render",
      description: "Write the last render as a binary STL.",
      inputSchema: obj({ path: str("Absolute output path (.stl).") }, ["path"]),
      run: (args) =>
        guard(async () => {
          if (!ws.model?.output.mesh) throw new ToolError("Nothing rendered yet.");
          const written = await host.writeFile(reqString(args, "path"), writeBinaryStl(ws.model.output.mesh));
          return [json({ written, triangles: ws.model.output.mesh.indices.length / 3 })];
        }),
    },
  ];
}

/** A mesh from a url: its name (the last part of the path) and bytes. */
async function fetchMesh(url: string): Promise<{ path: string; bytes: Uint8Array }> {
  let res: Response;
  try {
    res = await fetch(url);
  } catch (err) {
    throw new ToolError(`Could not fetch ${url} (${(err as Error).message}): the site may not allow it. Ask the person to download it and open it in ScadDesigner.`);
  }
  if (!res.ok) throw new ToolError(`HTTP ${res.status} for ${url}`);
  const name = decodeURIComponent(new URL(url).pathname.split("/").pop() || "target.stl");
  return { path: name, bytes: new Uint8Array(await res.arrayBuffer()) };
}

/** JSON for the model: one field per line for structure, but arrays of numbers (points, bounds, vectors) on one line — pretty-printed, a section's outline takes a line per coordinate and most of the answer. */
export function toolJson(value: unknown): string {
  const inline: string[] = [];
  const text = JSON.stringify(
    value,
    (_key, v) => (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "number" || (Array.isArray(x) && x.every((y) => typeof y === "number"))) ? `\u0000${inline.push(JSON.stringify(v)) - 1}` : v),
    1,
  );
  return text.replace(/"\\u0000(\d+)"/g, (_m, i) => inline[Number(i)]);
}

function textEdits(v: unknown): TextEdit[] {
  if (!Array.isArray(v) || v.length === 0) throw new ToolError("edits must be a non-empty list of { old_text, new_text }");
  return v.map((e, i) => {
    if (typeof e !== "object" || e === null) throw new ToolError(`edit ${i + 1} must be an object { old_text, new_text }`);
    const { old_text, new_text, replace_all, ...rest } = e as Record<string, unknown>;
    if (Object.keys(rest).length) throw new ToolError(`edit ${i + 1} takes no ${Object.keys(rest).join(", ")}: use old_text, new_text and replace_all`);
    if (typeof old_text !== "string" || typeof new_text !== "string") throw new ToolError(`edit ${i + 1} needs old_text and new_text as strings`);
    if (replace_all !== undefined && typeof replace_all !== "boolean") throw new ToolError(`edit ${i + 1}: replace_all must be true or false`);
    return { oldText: old_text, newText: new_text, ...(replace_all ? { replaceAll: true } : {}) };
  });
}

function optCut(v: unknown): { axis: "x" | "y" | "z"; at: number; keep?: "below" | "above" } | { origin: Vec3; normal: Vec3 } | undefined {
  if (v === undefined) return undefined;
  const c = v as Record<string, unknown>;
  if (typeof v === "object" && v !== null && (c.axis === "x" || c.axis === "y" || c.axis === "z") && typeof c.at === "number" && Number.isFinite(c.at) && (c.keep === undefined || c.keep === "below" || c.keep === "above")) {
    return { axis: c.axis, at: c.at, ...(c.keep ? { keep: c.keep as "below" | "above" } : {}) };
  }
  if (typeof v === "object" && v !== null && isVec3(c.origin) && isVec3(c.normal)) return { origin: c.origin, normal: c.normal };
  throw new ToolError('cut must be {axis: "x"|"y"|"z", at, keep?: "below"|"above"} or {origin: [x, y, z], normal: [x, y, z]}');
}

function optNotes(v: unknown): boolean | number[] | undefined {
  if (v === undefined || typeof v === "boolean") return v;
  if (Array.isArray(v) && v.every((x) => Number.isInteger(x))) return v as number[];
  throw new ToolError("notes must be true, false or a list of note numbers, e.g. [3, 5]");
}

function obj(properties: Record<string, unknown>, required: string[] = []) {
  return { type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false };
}

function str(description: string) {
  return { type: "string", description };
}

function vec3(description: string) {
  return { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description };
}

function isVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isFinite(x));
}

function reqString(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== "string" || v.length === 0) throw new ToolError(`${key} is required and must be a string`);
  return v;
}

function optString(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw new ToolError(`${key} must be a string`);
  return v;
}

function optNumber(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key];
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) throw new ToolError(`${key} must be a number`);
  return v;
}

function optVec3(args: Record<string, unknown>, key: string): Vec3 | undefined {
  const v = args[key];
  if (v === undefined) return undefined;
  if (!isVec3(v)) throw new ToolError(`${key} must be [x, y, z]`);
  return v;
}

function optEnum<T extends string>(args: Record<string, unknown>, key: string, values: readonly T[]): T | undefined {
  const v = args[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !values.includes(v as T)) throw new ToolError(`${key} must be one of ${values.join(", ")}`);
  return v as T;
}
