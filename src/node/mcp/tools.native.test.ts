// The agent loop end to end through the MCP handler and the real OpenSCAD: open a target, render a first attempt that misses a hole, find the miss with compare, fix it, and see the deviation drop. Skipped without openscad.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NativeEngine } from "@/node/native-engine";
import { createHandler } from "@/node/mcp/protocol";
import { createTools, INSTRUCTIONS } from "@/node/mcp/tools";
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

test("open_target → render → compare → fix → compare, through the MCP handler", { skip, timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "scad-designer-test-"));
  const target = await renderProject(engine, { files: { "t.scad": TARGET }, main: "t.scad" }, { trace: false });
  await writeFile(join(dir, "target.stl"), writeBinaryStl(target.mesh!));
  const scad = join(dir, "part.scad");
  await writeFile(scad, ATTEMPT);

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
