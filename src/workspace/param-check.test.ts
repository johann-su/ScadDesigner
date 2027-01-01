import { test } from "node:test";
import assert from "node:assert/strict";
import { parameterVariants } from "@/workspace/param-check";
import type { CustomizerParam } from "@/engine/pipeline";

const PARAMS: CustomizerParam[] = [
  { name: "width", type: "number", initial: 40, min: 20, max: 100, step: 5 },
  { name: "t", type: "number", initial: 1, min: 1, max: 8, step: 0.5 },
  { name: "holes", type: "boolean", initial: true },
  { name: "style", type: "string", initial: "round", options: [{ name: "round", value: "round" }, { name: "square", value: "square" }] },
  { name: "count", type: "number", initial: 2, options: [1, 2, 4].map((v) => ({ name: String(v), value: v })) },
  { name: "label", type: "string", initial: "x" },
  { name: "free", type: "number", initial: 7 },
  { name: "v", type: "number", initial: [1, 2] },
];

test("each parameter is tried at the ends of its range, each option, each switch flipped, then all at min, all at max and a few mixes", () => {
  const { variants, notChecked } = parameterVariants(PARAMS, { combinations: 2 });
  const labels = variants.map((v) => v.label);
  assert.deepEqual(labels.slice(0, 7), ["width = 20", "width = 100", "t = 8", "holes = false", 'style = "square"', "count = 1", "count = 4"]);
  assert.deepEqual(variants.find((v) => v.label === "all ranged numbers at their minimum")!.set, { width: 20, t: 1 });
  assert.deepEqual(variants.find((v) => v.label === "all ranged numbers at their maximum")!.set, { width: 100, t: 8 });
  const mixes = variants.filter((v) => v.label.startsWith("mix"));
  assert.equal(mixes.length, 2);
  // A mix sets every checkable parameter, ranged numbers on their step.
  for (const m of mixes) {
    assert.deepEqual(Object.keys(m.set).sort(), ["count", "holes", "style", "t", "width"]);
    assert.equal(((m.set.width as number) - 20) % 5, 0);
  }
  assert.deepEqual(notChecked.map((n) => n.name), ["label", "free", "v"]);
  assert.match(notChecked[1].why, /add one \(\/\/ \[min:step:max\]\)/);
});

test("the same seed gives the same mixes; only and max narrow it down", () => {
  assert.deepEqual(parameterVariants(PARAMS, { seed: 5 }), parameterVariants(PARAMS, { seed: 5 }));
  const some = parameterVariants(PARAMS, { only: ["width"], combinations: 3 });
  assert.deepEqual(some.variants.map((v) => v.label), ["width = 20", "width = 100"]);
  assert.equal(parameterVariants(PARAMS, { max: 3 }).variants.length, 3);
});
