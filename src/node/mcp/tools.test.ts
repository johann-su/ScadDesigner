import { test } from "node:test";
import assert from "node:assert/strict";
import { toolJson } from "@/node/mcp/tools";

test("tool JSON keeps number arrays on one line and parses back to the same value", () => {
  const value = { bounds: { min: [0, -1.5, 2] }, points: [[1, 2], [3, 4]], hotspots: [{ center: [1, 2, 3], code: [{ line: 4 }] }], empty: [], mixed: [1, "a"], text: "a [1, 2] b" };
  const text = toolJson(value);
  assert.deepEqual(JSON.parse(text), value);
  assert.match(text, /"min": \[0,-1\.5,2\]/);
  assert.match(text, /"points": \[\[1,2\],\[3,4\]\]/);
  // Structure still gets a line per field.
  assert.ok(text.split("\n").length > 10);
});
