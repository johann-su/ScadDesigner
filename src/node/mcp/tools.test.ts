import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createTools, serverInstructions, toolJson } from "@/node/mcp/tools";
import { box } from "@/core/mesh/primitives";
import { writeBinaryStl } from "@/core/mesh/stl";
import type { Engine } from "@/engine/types";

test("tool JSON keeps number arrays on one line and parses back to the same value", () => {
  const value = { bounds: { min: [0, -1.5, 2] }, points: [[1, 2], [3, 4]], hotspots: [{ center: [1, 2, 3], code: [{ line: 4 }] }], empty: [], mixed: [1, "a"], text: "a [1, 2] b" };
  const text = toolJson(value);
  assert.deepEqual(JSON.parse(text), value);
  assert.match(text, /"min": \[0,-1\.5,2\]/);
  assert.match(text, /"points": \[\[1,2\],\[3,4\]\]/);
  // Structure still gets a line per field.
  assert.ok(text.split("\n").length > 10);
});

test("open_target takes a mesh from a url as well as a path", async () => {
  const stl = writeBinaryStl(box([0, 0, 0], [12, 8, 4]));
  const server = createServer((_req, res) => res.writeHead(200, { "content-type": "model/stl" }).end(stl));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const engine: Engine = { name: "none", run: () => Promise.reject(new Error("no engine")) };
    const open = createTools(engine).find((t) => t.name === "open_target")!;
    const port = (server.address() as { port: number }).port;
    const info = JSON.parse((await open.run({ url: `http://127.0.0.1:${port}/parts/block.stl` }))[0].text!);
    assert.deepEqual([info.name, info.bounds.size, info.watertight], ["block.stl", [12, 8, 4], true]);
    await assert.rejects(open.run({}), /Give the mesh's path, or a url/);
  } finally {
    server.close();
  }
});

test("the server a tab may connect to says when its tools run in the tab", () => {
  assert.match(serverInstructions([], { localTab: true }), /Where the tools run: when the person has ScadDesigner open in a browser on this computer/);
  assert.doesNotMatch(serverInstructions([]), /Where the tools run/);
});
