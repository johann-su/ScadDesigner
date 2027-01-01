// The agent loop end to end through the MCP handler and the real OpenSCAD: open a target, render a first attempt that misses a hole, find the miss with compare, fix it, and see the deviation drop. Skipped without openscad.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NativeEngine } from "@/node/native-engine";
import { createHandler } from "@/workspace/mcp/protocol";
import { createPrompts, createTools, INSTRUCTIONS, serverInstructions } from "@/node/mcp/tools";
import { loadSkills } from "@/node/skill-files";
import { Workspace } from "@/workspace/workspace";
import { existsSync } from "node:fs";
import { LIBRARY_ZIPS } from "@/node/libraries";
import { renderProject } from "@/engine/pipeline";
import { writeBinaryStl } from "@/core/mesh/stl";

const engine = new NativeEngine({ timeoutMs: 60_000 });
const skip = (await engine.available()) ? false : "openscad not found (set OPENSCAD_BIN)";

const TARGET = `difference() {
  cube([40, 20, 6]);
  translate([30, 10, -1]) cylinder(d = 8, h = 8, $fn = 64);
}
translate([0, 0, 6]) cube([6, 20, 14]);
`;

const ATTEMPT = `// first attempt: the wall is right, the hole is missing
cube([40, 20, 6]);
translate([0, 0, 6]) cube([6, 20, 14]);
`;

const FIXED = `difference() {
  cube([40, 20, 6]);
  translate([30, 10, -1]) cylinder(d = 8, h = 8, $fn = 64);
}
translate([0, 0, 6]) cube([6, 20, 14]);
`;

type Content = { type: string; text?: string; data?: string };

/** A fresh MCP server and a way to call its tools; a tool error fails the test. */
function session() {
  const handle = createHandler({ name: "t", version: "0", instructions: INSTRUCTIONS }, createTools(engine));
  let id = 0;
  const tool = async (name: string, args: object = {}) => {
    const r = (await handle(JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }))) as {
      result: { content: Content[]; isError?: boolean };
    };
    assert.ok(!r.result.isError, `${name}: ${r.result.content[0]?.text}`);
    return r.result.content;
  };
  const data = (content: Content[]) => JSON.parse(content.find((c) => c.type === "text")!.text!);
  return { tool, data };
}

/** Call a tool through the session's handler, turning a tool error into a rejection with its message (session().tool fails the test instead). */
function looseTool(tool: (name: string, args?: object) => Promise<Content[]>, name: string, args: object): Promise<Content[]> {
  return tool(name, args).catch((e: Error) => {
    throw new Error(String(e.message).replace(/^.*?: /s, "").replace(/\n\nexpected[\s\S]*$/, ""));
  });
}

async function targetFile(dir: string): Promise<string> {
  const target = await renderProject(engine, { files: { "t.scad": TARGET }, main: "t.scad" }, { trace: false });
  const path = join(dir, "target.stl");
  await writeFile(path, writeBinaryStl(target.mesh!));
  return path;
}

test("open_target → render → compare → fix → compare, through the MCP handler", { skip, timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "scad-designer-test-"));
  await targetFile(dir);
  const scad = join(dir, "part.scad");
  await writeFile(scad, ATTEMPT);
  const { tool, data } = session();

  const opened = data(await tool("open_target", { path: join(dir, "target.stl") }));
  assert.deepEqual(opened.bounds.size, [40, 20, 20]);
  assert.equal(opened.watertight, true);

  const first = data(await tool("render", { path: scad }));
  assert.equal(first.ok, true);
  assert.deepEqual(first.parts.map((p: { line: number }) => p.line).sort(), [2, 3]);

  const before = data(await tool("compare", { tolerance: 0.05 }));
  // The uncut hole: the model has material where the target has none.
  assert.ok(before.volume.excess > 300 && before.volume.excess < 450, `excess ${before.volume.excess}`);
  const hole = before.hotspots.find((h: { kind: string }) => h.kind === "excess");
  assert.ok(hole, "hole found");
  assert.ok(Math.abs(hole.center[0] - 30) < 3 && Math.abs(hole.center[1] - 10) < 3);
  assert.ok(hole.nearestCode.some((c: { line: number }) => c.line === 2), "points at the plate's line");

  const section = await tool("section", { axis: "z", at: 3 });
  assert.equal(section[0].type, "image");
  const cut = data(section);
  assert.ok(cut.target.some((l: { kind: string; r: number; center: number[] }) => l.kind === "circle" && Math.abs(l.r - 4) < 0.01 && l.center[0] === 30));

  const pic = await tool("view", { model: "source", target: "ghost", width: 320, height: 240 });
  assert.equal(pic[0].type, "image");
  assert.ok(Buffer.from(pic[0].data!, "base64").subarray(1, 4).toString() === "PNG");

  await writeFile(scad, FIXED);
  data(await tool("render"));
  const after = data(await tool("compare"));
  assert.ok(after.onTarget.withinPct > 99, `within ${after.onTarget.withinPct}`);
  assert.ok(after.volume.excess < 5 && after.volume.missing < 5);

  const traced = data(await tool("trace", { point: [34, 10, 3] }));
  assert.equal(traced.line, 3);
  assert.match(traced.call, /^cylinder/);
});

const NOTED = `plate = 6;
module hole(x) {
  // @note 2 at [31.5, -10, 2]: only this copy gets a countersink
  translate([x, -10, -1]) cylinder(d = 3, h = 8, $fn = 32);
}
// @note 6 on target at [34, 10, 3]: a bearing seat, keep it exact
difference() {
  cube([40, 20, plate]);
  // @note 1 at [34, 10, 3]: make this a counterbore for M4
  translate([30, 10, -1]) cylinder(d = 8, h = 8, $fn = 64);
}
translate([0, 0, 6]) cube([6, 20, 14]); // @note: round the top edge of this wall
difference() { translate([0, -15, 0]) cube([40, 10, 4]); hole(8); hole(30); }
// @ask 4 at [3, 10, 20]: is the wall 6 or 6.35 thick? Assuming 6.
// @answer 4: 6.35, a quarter inch
// @done 5: make the plate 6 thick — it is
// @note 9 at [1, 2]: broken
`;

test("notes in the code come back from render placed on the geometry, and new ones are flagged once", { skip, timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "scad-designer-test-"));
  const scad = join(dir, "part.scad");
  await writeFile(scad, NOTED);
  const lineOf = (src: string, text: string) => src.split("\n").findIndex((l) => l.includes(text)) + 1;
  const { tool, data } = session();
  data(await tool("open_target", { path: await targetFile(dir) }));

  const { notes } = data(await tool("render", { path: scad }));
  assert.deepEqual(notes.open.map((n: { id: number }) => n.id), [2, 6, 1, 7]);
  assert.deepEqual(notes.answered.map((n: { id: number; answer: string }) => [n.id, n.answer]), [[4, "6.35, a quarter inch"]]);
  assert.deepEqual([notes.waiting, notes.done], [[], 1]);
  assert.deepEqual(notes.problems.map((p: { line: number }) => p.line), [lineOf(NOTED, "@note 9")]);
  assert.deepEqual([...notes.new].sort(), [1, 2, 4, 6, 7]);
  const byId = (id: number) => [...notes.open, ...notes.answered].find((n: { id: number }) => n.id === id);
  type Surface = { kind: string; role?: string; diameter?: number; center?: number[]; normal?: number[]; offset?: number; summary: string };
  const close = (a: number[], b: number[], tol = 0.01) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);
  const isHole = (s: Surface, d: number, axisAt: [number, number]) => s.kind === "cylinder" && s.role === "hole" && Math.abs(s.diameter! - d) <= 0.01 && close(s.center!.slice(0, 2), axisAt);

  // On the bore: the line below it, and the face is read as the hole it is.
  const bore = byId(1);
  assert.deepEqual([bore.code.line, bore.code.found], [lineOf(NOTED, "translate([30, 10, -1])"), "below the note"]);
  assert.match(bore.code.call, /^translate/);
  assert.ok(close(bore.pin, [34, 10, 3]), String(bore.pin));
  assert.ok(isHole(bore.surface, 8, [30, 10]), bore.surface.summary);
  assert.equal(bore.warning, undefined);

  // In a module used twice: both copies share the line, the point picks the copy meant.
  const copy = byId(2);
  assert.deepEqual([copy.code.line, copy.code.inModule, copy.pieces], [4, "hole", 2]);
  assert.ok(isHole(copy.surface, 3, [30, -10]), copy.surface.summary);

  // On the target: placed on the target mesh, with the model code nearest it.
  const seat = byId(6);
  assert.equal(seat.on, "target");
  assert.ok(isHole(seat.surface, 8, [30, 10]), seat.surface.summary);
  assert.deepEqual([seat.code.line, seat.code.found], [lineOf(NOTED, "translate([30, 10, -1])"), "by its point"]);

  // Written by hand at the end of a line, without a number or a point.
  const wall = byId(7);
  assert.deepEqual([wall.numbered, wall.code.line], [false, lineOf(NOTED, "cube([6, 20, 14])")]);
  assert.ok(wall.pin && wall.surface);

  // A question below everything: about no code, found by its point on the wall's top.
  const ask = byId(4);
  assert.equal(ask.code.line, lineOf(NOTED, "cube([6, 20, 14])"));
  assert.ok(ask.surface.kind === "plane" && close(ask.surface.normal, [0, 0, 1]) && Math.abs(ask.surface.offset - 20) <= 0.01, ask.surface.summary);
  assert.match(ask.warning, /about no code/);

  const status = data(await tool("status"));
  assert.deepEqual(status.notes, { open: 4, answered: 1, waiting: 0, done: 1, problems: 1 });

  const pic = await tool("view", { notes: true, focus: { note: 1 }, width: 320, height: 240 });
  assert.equal(pic[0].type, "image");
  assert.deepEqual(data(pic).legend.notes.map((n: { id: number }) => n.id), [2, 6, 1, 7, 4]);

  // A note added since: the only new one at the next render.
  await writeFile(scad, NOTED.replace("difference() {\n  cube([40, 20, plate]);", "difference() {\n  // @note 8: thinner plate\n  cube([40, 20, plate]);"));
  const again = data(await tool("render")).notes;
  assert.deepEqual(again.new, [8]);
  assert.equal(again.open.find((n: { id: number }) => n.id === 8).code.line, lineOf(NOTED, "cube([40, 20, plate])") + 1);

  // A render that fails still lists the notes, with their code and without a place.
  await writeFile(scad, "// @note 1: fix me\ncube([1, 2, 3]\n");
  const failed = data(await tool("render"));
  assert.equal(failed.ok, false);
  assert.match(failed.notes.open[0].warning, /render failed/);
});

const ON_EDGES = `difference() {
  cube([40, 20, 6]);
  // @note 1 on edge at [34, 10, 6]: chamfer this rim 0.5 mm
  translate([30, 10, -1]) cylinder(d = 8, h = 8, $fn = 64);
}
translate([0, 0, 6]) cube([6, 20, 14]); // @note 2 on corner at [6, 20, 20]: round this corner
// @note 4 on target edge at [40, 0, 3]: keep this edge sharp
// @note 3 on edge: which one?
`;

test("notes on edges and corners are pinned on the nearest one, with the faces that meet there and their code", { skip, timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "scad-designer-test-"));
  const scad = join(dir, "part.scad");
  await writeFile(scad, ON_EDGES);
  const lineOf = (text: string) => ON_EDGES.split("\n").findIndex((l) => l.includes(text)) + 1;
  const { tool, data } = session();
  data(await tool("open_target", { path: await targetFile(dir) }));
  const { notes } = data(await tool("render", { path: scad }));
  const byId = (id: number) => notes.open.find((n: { id: number }) => n.id === id);
  type Side = { summary: string; code?: { line: number; call: string } };

  // The bore's rim: a round edge between the hole and the plate's top, each with its line.
  const rim = byId(1);
  assert.equal(rim.element, "edge");
  assert.equal(rim.surface, undefined);
  assert.ok(rim.edge.kind === "circle" && Math.abs(rim.edge.diameter - 8) < 0.01 && Math.abs(rim.edge.center[2] - 6) < 0.01, rim.edge.summary);
  assert.ok(Math.hypot(rim.pin[0] - 34, rim.pin[1] - 10, rim.pin[2] - 6) < 0.05, String(rim.pin));
  const sides = rim.edge.faces as Side[];
  assert.deepEqual(sides.map((f) => f.code?.line).sort(), [lineOf("cube([40, 20, 6])"), lineOf("cylinder(d = 8")].sort());
  assert.ok(sides.some((f) => f.summary.startsWith("hole Ø8")) && sides.some((f) => f.summary.startsWith("flat face facing +Z")));
  assert.equal(rim.warning, undefined);

  // The wall's top corner, from a note at the end of the wall's line.
  const corner = byId(2);
  assert.equal(corner.element, "corner");
  assert.deepEqual(corner.corner.point, [6, 20, 20]);
  assert.equal(corner.corner.faces.length, 3);
  assert.ok((corner.corner.faces as Side[]).every((f) => f.code?.line === lineOf("cube([6, 20, 14])")));

  // On the target: its vertical edge, with the model code nearest.
  const sharp = byId(4);
  assert.ok(sharp.on === "target" && sharp.edge.kind === "line" && Math.abs(sharp.edge.length - 6) < 0.01, sharp.edge?.summary);
  assert.ok((sharp.edge.faces as Side[]).every((f) => f.code === undefined));

  // Without a point there is no telling which edge.
  assert.match(byId(3).warning, /needs at \[x, y, z\] to say which/);
});

const SEVERAL = `module hole(x) translate([x, 10, -1]) cylinder(d = 6, h = 8, $fn = 48);
difference() {
  cube([40, 20, 6]);
  // @note 1 on edge at [13, 10, 6] [33, 10, 6]: chamfer both rims 0.5 mm
  hole(10); hole(30);
}
translate([0, 0, 6]) cube([6, 20, 14]); // @note 2 on edge at [3, 0, 20] corner [40, 20, 6] [100, 100, 100]: soften these
`;

test("a note at several places is placed at each by its own point, with a pin at each", { skip, timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "scad-designer-test-"));
  const scad = join(dir, "part.scad");
  await writeFile(scad, SEVERAL);
  const lineOf = (text: string) => SEVERAL.split("\n").findIndex((l) => l.includes(text)) + 1;
  const { tool, data } = session();
  const { notes } = data(await tool("render", { path: scad }));
  const byId = (id: number) => notes.open.find((n: { id: number }) => n.id === id);
  type Loc = { n: number; element?: string; pin?: number[]; edge?: { kind: string; diameter?: number; center?: number[]; faces: { code?: { line: number } }[] }; corner?: { point: number[] }; warning?: string };

  // Both rims of the holes one module makes: the comment sits above the calls, each rim is found by its point.
  const rims = byId(1);
  assert.equal(rims.code.line, lineOf("hole(10); hole(30);"));
  assert.equal(rims.pin, undefined);
  const locs = rims.locations as Loc[];
  assert.deepEqual(locs.map((l) => [l.n, l.element, l.edge?.kind]), [[1, "edge", "circle"], [2, "edge", "circle"]]);
  assert.deepEqual(locs.map((l) => l.edge!.center!.slice(0, 2)), [[10, 10], [30, 10]]);
  assert.ok(locs.every((l) => Math.abs(l.edge!.diameter! - 6) < 0.01 && !l.warning));
  assert.ok(locs.every((l) => l.edge!.faces.some((f) => f.code?.line === lineOf("module hole"))));

  // Edges and a corner of different code, and a place where nothing is: that one says so, the others do not.
  const soften = byId(2) as { locations: Loc[] };
  assert.deepEqual(soften.locations.map((l) => l.element), ["edge", "corner", "edge"]);
  assert.ok(soften.locations[0].edge!.faces.every((f) => f.code?.line === lineOf("cube([6, 20, 14])")));
  assert.deepEqual(soften.locations[1].corner!.point, [40, 20, 6]);
  assert.deepEqual(soften.locations.map((l) => !!l.warning), [false, false, true]);
  assert.match(soften.locations[2].warning!, /nearest edge is [\d.]+ mm from its point/);

  // A pin at each place, and focus frames them all.
  const pic = await tool("view", { notes: true, focus: { note: 1 }, width: 320, height: 240 });
  assert.equal(pic[0].type, "image");
  assert.deepEqual(data(pic).legend.notes.map((n: { id: number; pins?: number }) => [n.id, n.pins]), [[1, 2], [2, 3]]);
});

test("inspect reads a hole's diameter, the wall behind it, a plate's thickness and an edge, on the render and on the target", { skip, timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "scad-designer-test-"));
  const { tool, data } = session();
  data(await tool("open_target", { path: await targetFile(dir) }));
  data(await tool("render", { source: TARGET }));

  // The hole's wall at x = 34: a Ø8 hole along Z, made by the cylinder on line 3; 6 mm of plate behind it to x = 40, 8 mm across to the far wall.
  const wall = data(await tool("inspect", { point: [34, 10, 3] }));
  assert.equal(wall.surface.kind, "cylinder");
  assert.equal(wall.surface.role, "hole");
  assert.ok(Math.abs(wall.surface.diameter - 8) < 0.02, `diameter ${wall.surface.diameter}`);
  assert.equal(wall.code.line, 3);
  assert.ok(Math.abs(wall.thickness - 6) < 0.02, `thickness ${wall.thickness}`);
  assert.ok(Math.abs(wall.across - 8) < 0.02, `across ${wall.across}`);

  // The plate's top face: 6 mm thick, open above.
  const top = data(await tool("inspect", { point: [20, 10, 6] }));
  assert.equal(top.surface.kind, "plane");
  assert.ok(Math.abs(top.thickness - 6) < 1e-3);
  assert.equal(top.across, null);

  // The same hole on the target mesh, and its rim as an edge.
  const onTarget = data(await tool("inspect", { point: [34, 10, 3], on: "target" }));
  assert.ok(Math.abs(onTarget.surface.diameter - 8) < 0.02);
  const rim = data(await tool("inspect", { point: [34, 10, 6], element: "edge" }));
  assert.equal(rim.edge.kind, "circle");
  assert.ok(Math.abs(rim.edge.diameter - 8) < 0.02);
});

test("compare warns when the target sits away from the model, and says nothing once it is placed", { skip, timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "scad-designer-test-"));
  const path = await targetFile(dir);
  const { tool, data } = session();
  data(await tool("open_target", { path, translate: [98, 98, 0] }));
  data(await tool("render", { source: TARGET }));
  const apart = data(await tool("compare", {}));
  assert.match(apart.warning, /hardly overlap.*place "bed"/);
  data(await tool("open_target", { path }));
  assert.equal(data(await tool("compare", {})).warning, undefined);
});

test("two meshes compare through render { source: import(…) }, lined up in their file coordinates", { skip, timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "scad-designer-test-"));
  const v1 = await targetFile(dir);
  const v2Mesh = await renderProject(engine, { files: { "v2.scad": TARGET.replace("d = 8", "d = 10") }, main: "v2.scad" }, { trace: false });
  const v2 = join(dir, "v2.stl");
  await writeFile(v2, writeBinaryStl(v2Mesh.mesh!));
  const { tool, data } = session();
  data(await tool("open_target", { path: v1 }));
  assert.equal(data(await tool("render", { source: `import("${v2}");` })).ok, true);
  const c = data(await tool("compare", { tolerance: 0.05 }));
  assert.equal(c.warning, undefined);
  // v2's hole is 1 mm wider all round: material v1 has and v2 lacks, around the hole.
  const hole = c.hotspots.find((h: { kind: string; center: number[] }) => h.kind === "missing" && Math.hypot(h.center[0] - 30, h.center[1] - 10) < 2);
  assert.ok(hole, JSON.stringify(c.hotspots.map((h: { kind: string; center: number[] }) => [h.kind, h.center])));
  assert.ok(hole.mean > 0.8 && hole.mean < 1.2, `mean ${hole.mean}`);
});

test("the workflows reach the model as the guide tool and the person as prompts, over the wire", { timeout: 30_000 }, async () => {
  const skills = loadSkills();
  const handle = createHandler({ name: "t", version: "0", instructions: serverInstructions(skills) }, createTools(engine, new Workspace(engine), skills), () => {}, createPrompts(skills));
  const rpc = async (method: string, params: object = {}) => ((await handle(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }))) as { result: Record<string, unknown> }).result;
  const init = await rpc("initialize", { protocolVersion: "2025-06-18" });
  assert.match(String(init.instructions), /guide \{topic\}.*recreate-mesh/);
  assert.deepEqual((init.capabilities as { prompts: object }).prompts, { listChanged: false });
  const prompts = (await rpc("prompts/list")).prompts as { name: string }[];
  assert.deepEqual(prompts.map((p) => p.name), ["design-part", "inspect-part", "recreate-mesh", "work-on-notes"]);
  const got = (await rpc("prompts/get", { name: "inspect-part", arguments: { task: "how thick is the floor of box.stl?" } })) as { messages: { content: { text: string } }[] };
  assert.match(got.messages[0].content.text, /Task: how thick is the floor of box\.stl\?\n\n# Inspect, measure and compare parts/);
  const topic = (await rpc("tools/call", { name: "guide", arguments: { topic: "design-part" } })) as { content: { text: string }[] };
  assert.match(topic.content[0].text, /^# Design a part from a description/);
  const bad = (await rpc("tools/call", { name: "guide", arguments: { topic: "nope" } })) as { isError: boolean };
  assert.equal(bad.isError, true);
});

test("close_target forgets a target left from an earlier task: pictures show the model alone and compare asks for one", { skip, timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "scad-designer-test-"));
  const { tool, data } = session();
  data(await tool("open_target", { path: await targetFile(dir) }));
  data(await tool("render", { source: ATTEMPT }));
  assert.equal(data(await tool("view", {})).legend.target, "orange, see-through");
  assert.match(data(await tool("close_target")).closed, /target\.stl$/);
  assert.equal(data(await tool("view", {})).legend.target, undefined);
  assert.equal(data(await tool("status")).target, null);
});

test("view shows only the notes asked for, lights what each is on, and shows a done one in grey when asked for", { skip, timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "scad-designer-test-"));
  const scad = join(dir, "part.scad");
  await writeFile(scad, NOTED);
  const { tool, data } = session();
  data(await tool("open_target", { path: await targetFile(dir) }));
  data(await tool("render", { path: scad }));
  type Shown = { id: number; kind: string; pin: string; lit?: string[] };
  const shown = async (args: object) => (data(await tool("view", args)).legend.notes ?? []) as Shown[];

  assert.deepEqual((await shown({ notes: true })).map((n) => n.id).sort((a, b) => a - b), [1, 2, 4, 6, 7]);
  const one = await shown({ notes: [1] });
  assert.deepEqual(one.map((n) => [n.id, n.lit]), [[1, ["face"]]]);
  // Focusing a note shows it alone; a done one only when asked for, in grey.
  assert.deepEqual((await shown({ focus: { note: 6 } })).map((n) => n.id), [6]);
  assert.deepEqual((await shown({ notes: [5, 1] })).map((n) => [n.id, n.kind, n.pin]), [[1, "note", "#e69f00"], [5, "done", "not placed"]]);
  assert.deepEqual(await shown({}), []);
  // Closed, note 1 is still where it was, and shown in grey when asked for.
  data(await tool("note", { action: "done", id: 1, text: "counterbored" }));
  data(await tool("render", {}));
  assert.ok(!(await shown({ notes: true })).some((n) => n.id === 1));
  assert.deepEqual((await shown({ notes: [1] })).map((n) => [n.kind, n.pin, n.lit]), [["done", "#9ea3ad", ["face"]]]);
  const missing = await tool("view", { notes: [99] }).catch((e: Error) => e);
  assert.match(String((missing as Error).message ?? missing), /no note 99/);
});

test("an edge note is lit as its edge", { skip, timeout: 120_000 }, async () => {
  const { tool, data } = session();
  data(await tool("render", { source: "// @note 3 on edge at [20, 0, 10]: chamfer this\ncube([40, 20, 10]);\n" }));
  assert.deepEqual(data(await tool("view", { notes: [3] })).legend.notes.map((n: { lit: string[] }) => n.lit), [["edge"]]);
});

test("note closes notes in the file and asks a question above the code at a point; a file changed meanwhile is refused", { skip, timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "scad-designer-test-"));
  const scad = join(dir, "part.scad");
  await writeFile(scad, NOTED);
  const { tool, data } = session();
  data(await tool("render", { path: scad }));

  const closed = data(await tool("note", { action: "done", id: 1, text: "counterbored Ø8.4 × 4 deep" }));
  assert.equal(closed.written, scad);
  assert.equal(closed.comment, "// @done 1 at [34, 10, 3]: make this a counterbore for M4 — counterbored Ø8.4 × 4 deep");
  // Another one before the next render: the notes are read again from the new text.
  data(await tool("note", { action: "done", id: 2, text: "countersunk only at x = 30" }));
  const file = await readFile(scad, "utf8");
  assert.ok(file.includes("  // @done 2 at [31.5, -10, 2]: only this copy gets a countersink — countersunk only at x = 30\n  translate([x, -10, -1])"));
  // A question needs a fresh render, so it lands above the right code.
  const early = await tool("note", { action: "ask", text: "x", at: [20, 5, 6] }).catch((e: Error) => e);
  assert.match(String((early as Error).message), /render again/);

  let notes = data(await tool("render", {})).notes;
  assert.deepEqual([notes.done, notes.open.map((n: { id: number }) => n.id).sort()], [3, [6, 7]]);
  const asked = data(await tool("note", { action: "ask", text: "Plate 6 or 8 thick?", at: [20, 5, 6] }));
  notes = data(await tool("render", {})).notes;
  const q = (await readFile(scad, "utf8")).split("\n");
  const at = q.findIndex((l: string) => l.includes(`@ask ${asked.id} at [20, 5, 6]: Plate 6 or 8 thick?`));
  assert.ok(at >= 0 && q[at + 1].trim().startsWith("cube([40, 20, plate])"), q.slice(at, at + 2).join("\n"));
  assert.deepEqual(notes.waiting, [asked.id]);

  // Someone edits the file: the next edit is refused until a render reads it again.
  await writeFile(scad, (await readFile(scad, "utf8")) + "// edited by hand\n");
  const refused = await tool("note", { action: "done", id: 6, text: "kept" }).catch((e: Error) => e);
  assert.match(String((refused as Error).message), /changed since the last render/);
});

test("on code rendered from source, note hands back the changed code and render without arguments renders it", { skip, timeout: 120_000 }, async () => {
  const { tool, data } = session();
  data(await tool("render", { source: NOTED }));
  const closed = data(await tool("note", { action: "done", id: 7, text: "rounded R2" }));
  assert.equal(closed.written, undefined);
  assert.match(closed.source, /cube\(\[6, 20, 14\]\); \/\/ @done: round the top edge of this wall — rounded R2/);
  assert.equal(data(await tool("render", {})).notes.done, 2);
});

const PROJECT_MAIN = `include <lib/holes.scad>
plate = 6;
difference() {
  cube([40, 20, plate]);
  hole(30, 10, 8);
}
`;
const PROJECT_LIB = `module hole(x, y, d) {
  translate([x, y, -1]) cylinder(d = d, h = 20, $fn = 48);
}
`;

async function projectDir(): Promise<{ dir: string; main: string }> {
  const dir = await mkdtemp(join(tmpdir(), "scad-designer-test-"));
  await mkdir(join(dir, "lib"));
  await writeFile(join(dir, "part.scad"), PROJECT_MAIN);
  await writeFile(join(dir, "lib", "holes.scad"), PROJECT_LIB);
  return { dir, main: join(dir, "part.scad") };
}

/** The text of a tool's first content; a tool error too, as its message. */
async function textOf(p: Promise<Content[]>): Promise<string> {
  try {
    return (await p)[0].text!;
  } catch (e) {
    return `ERROR ${(e as Error).message}`;
  }
}

test("a project file is read with line numbers, edited by exact replacement once read, and checked by OpenSCAD", { skip, timeout: 120_000 }, async () => {
  const { main } = await projectDir();
  const { tool, data } = session();
  data(await tool("render", { path: main }));
  const loose = (name: string, args: object = {}) => textOf(looseTool(tool, name, args));

  assert.match(await loose("edit_file", { edits: [{ old_text: "plate = 6;", new_text: "plate = 8;" }] }), /Read part\.scad with read_file before changing it/);
  const read = await loose("read_file");
  assert.match(read, /part\.scad — lines 1–6 of 6\n {5}1\tinclude <lib\/holes\.scad>\n {5}2\tplate = 6;/);

  const edited = await loose("edit_file", { edits: [{ old_text: "plate = 6;", new_text: "plate = 8;" }] });
  assert.match(edited, /Edited .*part\.scad: 1 replacement\.\n {5}1\tinclude/);
  assert.match(edited, / {5}2\tplate = 8;/);
  assert.match(edited, /OpenSCAD check: no errors or warnings/);
  assert.deepEqual(data(await tool("render", {})).bounds.size, [40, 20, 8]);

  // A dropped semicolon still parses — the hole becomes the cube's child — and the check says so, on its line.
  const childless = await loose("edit_file", { edits: [{ old_text: "  cube([40, 20, plate]);", new_text: "  cube([40, 20, plate])" }] });
  assert.match(childless, /parses, with warnings:\n {2}warning part\.scad:4: module cube\(\) does not support child modules/);
  // A real syntax error is written too (the agent sees it) and the check says where it fails.
  const broken = await loose("edit_file", { edits: [{ old_text: "  cube([40, 20, plate])\n", new_text: "  cube([40, 20, plate;\n" }] });
  assert.match(broken, /does not parse:\n {2}error part\.scad:4: /);
  assert.match(await loose("edit_file", { edits: [{ old_text: "  cube([40, 20, plate;\n", new_text: "  cube([40, 20, plate]);\n" }] }), /no errors/);
  // An edit in an included file, addressed by its project path.
  await loose("read_file", { file: "lib/holes.scad" });
  assert.match(await loose("edit_file", { file: "lib/holes.scad", edits: [{ old_text: "$fn = 48", new_text: "$fn = 64" }] }), /Edited .*lib\/holes\.scad: 1 replacement/);
});

test("the file tools stay inside the project folder, write only .scad, and refuse edits on text the agent hasn't seen", { skip, timeout: 120_000 }, async () => {
  const { dir, main } = await projectDir();
  const outside = await mkdtemp(join(tmpdir(), "scad-designer-outside-"));
  await writeFile(join(outside, "secret.scad"), "cube(1);\n");
  await symlink(join(outside, "secret.scad"), join(dir, "link.scad"));
  const { tool, data } = session();
  data(await tool("render", { path: main }));
  const loose = (name: string, args: object = {}) => textOf(looseTool(tool, name, args));

  assert.match(await loose("read_file", { file: "../x.scad" }), /outside the project folder/);
  assert.match(await loose("read_file", { file: join(outside, "secret.scad") }), /outside the project folder/);
  assert.match(await loose("read_file", { file: "link.scad" }), /leads outside the project folder/);
  assert.match(await loose("write_file", { file: "notes.txt", text: "x" }), /only \.scad files can be written/);

  // Someone else changes the file after the agent read it: the edit is refused until it reads again.
  await loose("read_file");
  await writeFile(main, PROJECT_MAIN.replace("plate = 6;", "plate = 7; // changed in the app"));
  assert.match(await loose("edit_file", { edits: [{ old_text: "difference() {", new_text: "union() {" }] }), /changed since you last read it/);
  assert.match(await loose("read_file"), /plate = 7; \/\/ changed in the app/);
  assert.match(await loose("edit_file", { edits: [{ old_text: "difference() {", new_text: "union() {" }] }), /1 replacement/);

  // A new file is created (folders made) and checked on its own; an existing one is replaced only once read.
  const created = await loose("write_file", { file: "lib/extra/boss.scad", text: "module boss() cylinder(d = 6, h = 4);\n" });
  assert.match(created, /Created .*lib\/extra\/boss\.scad \(1 lines\)\.\nOpenSCAD check: no errors/);
  assert.equal(await readFile(join(dir, "lib", "extra", "boss.scad"), "utf8"), "module boss() cylinder(d = 6, h = 4);\n");
  assert.match(await loose("write_file", { file: "lib/holes.scad", text: "" }), /Read lib\/holes\.scad with read_file/);
  // A near miss is explained, and nothing is written.
  assert.match(await loose("edit_file", { edits: [{ old_text: "union(){", new_text: "x" }] }), /not found/);
});

test("search, outline and find_symbol see every .scad file of the project", { skip, timeout: 120_000 }, async () => {
  const { main } = await projectDir();
  const { tool, data } = session();
  data(await tool("render", { path: main }));
  const loose = (name: string, args: object = {}) => textOf(looseTool(tool, name, args));

  assert.equal(await loose("search", { pattern: "cylinder(" }), '1 match for "cylinder(":\nlib/holes.scad:2:   translate([x, y, -1]) cylinder(d = d, h = 20, $fn = 48);');
  assert.match(await loose("search", { pattern: "^\\s*(cube|hole)\\(", regex: true }), /2 matches.*\npart\.scad:4: .*\npart\.scad:5: /);
  const o = await loose("outline");
  assert.match(o, /lib\/holes\.scad \(3 lines\)\n {6}1–3  module hole\(x, y, d\)/);
  assert.match(o, /part\.scad \(6 lines\)\n {8}1  include <lib\/holes\.scad>\n {8}2  plate = 6\n {6}3–6  makes: difference\(\) \{ cube, hole \}/);
  assert.equal(await loose("find_symbol", { name: "hole" }), "hole\ndefined:\n  lib/holes.scad:1  module: module hole(x, y, d) {\nused (1):\n  part.scad:5  call: hole(30, 10, 8);");
  assert.match(await loose("find_symbol", { name: "cube" }), /not defined in the project: a built-in/);
});

test("code passed as source is read and edited in memory, and render without arguments renders the edit", { skip, timeout: 120_000 }, async () => {
  const { tool, data } = session();
  data(await tool("render", { source: PROJECT_LIB + "hole(0, 0, 8);\n" }));
  const loose = (name: string, args: object = {}) => textOf(looseTool(tool, name, args));
  // The agent wrote it, so it may edit without reading first.
  assert.match(await loose("edit_file", { edits: [{ old_text: "hole(0, 0, 8);", new_text: "hole(0, 0, 12);" }] }), /Edited main\.scad: 1 replacement/);
  assert.deepEqual(data(await tool("render", {})).bounds.size.map((v: number) => Math.round(v)), [12, 12, 20]);
  assert.match(await loose("read_file"), /main\.scad — lines 1–4 of 4/);
  assert.equal(data(await tool("status")).project.main, "code passed as source");
});

test("with no project yet, reading a .scad by its absolute path opens its project; a note edit keeps a read file editable", { skip, timeout: 120_000 }, async () => {
  const { main } = await projectDir();
  await writeFile(main, PROJECT_MAIN.replace("  hole(30, 10, 8);", "  // @note 1 at [34, 10, 3]: 9 mm\n  hole(30, 10, 8);"));
  const { tool, data } = session();
  const loose = (name: string, args: object = {}) => textOf(looseTool(tool, name, args));
  assert.match(await loose("read_file", { file: main }), /part\.scad — lines 1–7 of 7/);
  assert.equal(data(await tool("render", {})).notes.open[0].id, 1);
  // The agent's own note edit doesn't make it read the file again.
  data(await tool("note", { action: "done", id: 1, text: "made it 9 mm" }));
  assert.match(await loose("edit_file", { edits: [{ old_text: "hole(30, 10, 8);", new_text: "hole(30, 10, 9);" }] }), /1 replacement/);
});

test("code that includes BOSL2 renders with the bundled copy, the one the browser uses", { skip: skip || (existsSync(join(LIBRARY_ZIPS, "BOSL2.zip")) ? false : "BOSL2 not fetched (npm run fetch:openscad)"), timeout: 120_000 }, async () => {
  const { tool, data } = session();
  const out = data(await tool("render", { source: "include <BOSL2/std.scad>\ncuboid([20, 20, 10], rounding = 2, $fn = 24);\n" }));
  assert.equal(out.ok, true);
  assert.deepEqual(out.diagnostics, []);
  assert.deepEqual(out.bounds.size, [20, 20, 10]);
  // Rounded: less than the 4000 mm³ of the sharp box.
  assert.ok(out.volume < 3990 && out.volume > 3800, `volume ${out.volume}`);
  assert.ok(data(await tool("status")).engine.libraries.some((l: string) => l.startsWith("BOSL2")));
});

test("check_print finds a floating piece and an overhang, names their code, and view tints them", { skip, timeout: 120_000 }, async () => {
  const { tool, data } = session();
  data(await tool("render", { source: "cube([10, 10, 20]);\ntranslate([-15, -15, 20]) cube([40, 40, 3]);\ntranslate([40, 0, 10]) cube([5, 5, 5]);\n" }));
  const r = data(await tool("check_print", {}));
  assert.equal(r.ok, false);
  assert.match(r.verdict, /won't print as it stands: 1 error/);
  const floating = r.issues.find((i: { kind: string }) => i.kind === "floating");
  assert.deepEqual([floating.severity, floating.code.line, floating.min, floating.max], ["error", 3, [40, 0, 10], [45, 5, 15]]);
  const over = r.issues.find((i: { kind: string }) => i.kind === "overhang");
  assert.deepEqual([over.severity, over.code.line], ["warning", 2]);
  assert.match(over.message, /up to 90° from vertical, 20 mm up/);
  const legend = data(await tool("view", { issues: true })).legend;
  assert.deepEqual([legend.issues.on, legend.issues.shown >= 2], ["model", true]);
  // A finer printer setting passes what the default flags; a re-render makes the old report stale.
  data(await tool("render", { source: "cube([0.6, 20, 10]);\n" }));
  assert.match(data(await tool("view", { issues: true })).legend.issues, /changed since the last check_print/);
  assert.equal(data(await tool("check_print", {})).issues.some((i: { kind: string }) => i.kind === "thin-wall"), true);
  assert.equal(data(await tool("check_print", { nozzle: 0.25 })).issues.some((i: { kind: string }) => i.kind === "thin-wall"), false);
});

test("check_parameters finds the values that break the part, a parameter that does nothing, and one it can't check; with fdm, the print problems too", { skip, timeout: 240_000 }, async () => {
  const { tool, data } = session();
  data(await tool("render", { source: `width = 40; // [20:5:100]
t = 3; // [0.1:0.1:6]
lift = 0; // [0:1:5]
unused = 3; // [1:1:9]
free = 2;
rounded = false;
cube([width, 20, t]);
translate([0, 0, t + lift]) cube([5, 20, 10]);
if (rounded) translate([width, 10, 0]) cylinder(d = 20, h = t, $fn = 48);
` }));
  const before = data(await tool("status")).lastRender.triangles;
  const r = data(await tool("check_parameters", { combinations: 0 }));
  const verdict = (label: string) => r.results.find((x: { label: string }) => x.label === label)?.verdict;
  assert.equal(verdict("width = 100"), "ok");
  assert.equal(verdict("rounded = true"), "ok");
  // Lifted off the plate, the block comes apart from it: wrong for any process. A thin plate is only a print problem.
  assert.equal(verdict("lift = 5"), "breaks the part");
  assert.match(r.results.find((x: { label: string }) => x.label === "lift = 5").problems[0], /comes apart: 2 pieces instead of 1/);
  assert.equal(verdict("t = 0.1"), "ok");
  assert.equal(verdict("unused = 9"), "no effect at the other values");
  assert.deepEqual(r.notChecked.map((n: { name: string }) => n.name), ["free"]);
  assert.match(r.summary, /variants need a look: .*breaks the part.*no effect/);
  const fdm = data(await tool("check_parameters", { parameters: ["t"], fdm: true }));
  const thin = fdm.results.find((x: { label: string }) => x.label === "t = 0.1");
  assert.equal(thin.verdict, "print warnings");
  assert.match(thin.print[0].message, /skin 0\.1 mm thick, thinner than one 0\.2 mm layer/);
  // The last render is untouched.
  assert.equal(data(await tool("status")).lastRender.triangles, before);
});

const HINGE = `$fn = 64;
difference() {
  cube([20, 20, 20], center = true);
  cylinder(r = 5.35, h = 30, center = true);
}
cylinder(r = 5, h = 24, center = true);
`;

test("clearance measures a print-in-place pin in its hole, names the tight spot's code, and gives a cut view of it", { skip, timeout: 120_000 }, async () => {
  const { tool, data } = session();
  data(await tool("render", { source: HINGE }));
  const loose = data(await tool("clearance", {}));
  assert.match(loose.between, /2 separate pieces/);
  const pair = loose.pairs[0];
  assert.equal(pair.verdict, "clear");
  assert.ok(pair.closest > 0.3 && pair.closest <= 0.35, String(pair.closest));
  const tight = data(await tool("clearance", { min_gap: 0.5 })).pairs[0];
  assert.equal(tight.verdict, "tight");
  // The hole's wall was cut by the cylinder on line 4, or it is the pin of line 6: the code where the gap is smallest, not the cube round it.
  assert.ok(tight.tight.length >= 1 && tight.tight[0].code && [4, 6].includes(tight.tight[0].code.line), JSON.stringify(tight.tight[0]));
  // The rim round the hole, where the gap opens out over the flat face, is part of that spot, not specks of its own.
  assert.equal(tight.tight.length, 1, JSON.stringify(tight.tight.map((t: { area: number }) => t.area)));
  // The suggested view cuts across the gap; drawn, it says what was cut away.
  const v = data(await tool("view", tight.view)).legend;
  assert.match(v.cut.removed, /^[xyz] > /);
});

test("clearance finds parts of an assembly that interfere, each rendered on its own; and a model that fits a target", { skip, timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "scad-designer-test-"));
  const main = join(dir, "assembly.scad");
  await writeFile(main, "cube([20, 20, 5]);\ntranslate([0, 0, 4]) cube([20, 20, 5]);\n");
  const { tool, data } = session();
  data(await tool("render", { path: main }));
  const r = data(await tool("clearance", { parts: [1, 2] }));
  assert.match(r.between, /lines 1, 2, each rendered on its own/);
  assert.equal(r.pairs[0].verdict, "interfere");
  assert.ok(r.pairs[0].overlap.volume > 380 && r.pairs[0].overlap.volume < 420, String(r.pairs[0].overlap.volume));
  assert.match(String(await tool("clearance", { parts: [1, 3] }).catch((e: Error) => e.message)), /No top-level statement starts on line 3\. Parts there are: 1 \(cube/);
  // A lid over a box given as a mesh: 0.2 mm all round.
  const box = await renderProject(engine, { files: { "b.scad": "difference() { cube([30, 30, 20]); translate([2, 2, 2]) cube([26, 26, 30]); }" }, main: "b.scad" }, { trace: false });
  await writeFile(join(dir, "box.stl"), writeBinaryStl(box.mesh!));
  data(await tool("open_target", { path: join(dir, "box.stl") }));
  data(await tool("render", { source: "difference() { translate([-2.2, -2.2, 15]) cube([34.4, 34.4, 7.2]); translate([-0.2, -0.2, 14]) cube([30.4, 30.4, 7]); }" }));
  const fit = data(await tool("clearance", { target: true, min_gap: 0.3 })).pairs[0];
  assert.deepEqual([fit.a, fit.b], ["the model", "the target"]);
  assert.ok(Math.abs(fit.closest - 0.2) < 0.02, String(fit.closest));
  assert.equal(fit.verdict, "tight");
});

test("view cuts the picture open at a plane, by axis or by point and normal, and frames what is left", { skip, timeout: 120_000 }, async () => {
  const { tool, data } = session();
  data(await tool("render", { source: HINGE }));
  const byAxis = data(await tool("view", { cut: { axis: "y", at: 0 } })).legend;
  assert.equal(byAxis.cut.removed, "y > 0");
  assert.match(byAxis.cut.faces, /hatched, one colour per solid piece/);
  assert.equal(data(await tool("view", { cut: { axis: "z", at: 2, keep: "above" } })).legend.cut.removed, "z < 2");
  assert.match(data(await tool("view", { cut: { origin: [0, 0, 0], normal: [1, 1, 0] } })).legend.cut.removed, /normal \[0\.707, 0\.707, 0\] points to/);
  assert.match(String(await tool("view", { cut: { axis: "w", at: 0 } }).catch((e: Error) => e.message)), /cut must be/);
});
