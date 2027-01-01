// The workflows in skills/ against the tools they tell the model to call: every `tool { … }` a skill shows must name a real tool, use only arguments that tool takes, and give its enumerated arguments values it accepts. A skill that drifts from the tools teaches the model calls that fail.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadSkills } from "@/node/skill-files";
import { createPrompts, createTools, serverInstructions } from "@/node/mcp/tools";
import type { Engine } from "@/engine/types";

const skills = loadSkills();
const tools = createTools({ name: "stub" } as unknown as Engine, undefined, skills);
const schemas = new Map(tools.map((t) => [t.name, t.inputSchema as { properties: Record<string, { enum?: string[] }> }]));

/** Every `name { … }` in backticks whose name is a tool, with its top-level keys and their string values. */
function calls(text: string): { tool: string; keys: Map<string, string | null>; snippet: string }[] {
  const out = [];
  for (const m of text.matchAll(/`([a-z_]+) \{([^`]*)\}`/g)) {
    const [snippet, tool, body] = m;
    const keys = new Map<string, string | null>();
    let depth = 0, i = 0;
    while (i < body.length) {
      const ch = body[i];
      if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") depth--;
      else if (depth === 0) {
        const kv = /^([a-z_]+):\s*("([^"]*)")?/.exec(body.slice(i));
        if (kv && (i === 0 || /[\s,{]/.test(body[i - 1]))) {
          keys.set(kv[1], kv[3] ?? null);
          i += kv[0].length;
          continue;
        }
      }
      i++;
    }
    out.push({ tool, keys, snippet });
  }
  return out;
}

test("there are the four workflows, each named after its directory with a title and a description", () => {
  assert.deepEqual(skills.map((s) => s.name), ["design-part", "inspect-part", "recreate-mesh", "work-on-notes"]);
  for (const s of skills) {
    assert.ok(s.title.length > 5 && s.description.length > 40, s.name);
    assert.ok(!s.body.startsWith("---"), `${s.name}: frontmatter left in the body`);
  }
});

test("every tool call a workflow shows names a real tool, with arguments it takes and values it accepts", () => {
  let checked = 0;
  for (const s of skills) {
    for (const c of calls(s.body)) {
      const schema = schemas.get(c.tool);
      assert.ok(schema, `${s.name}: \`${c.snippet}\` calls no tool`);
      for (const [key, value] of c.keys) {
        const prop: { enum?: string[] } | undefined = schema.properties[key];
        assert.ok(prop, `${s.name}: \`${c.snippet}\` — ${c.tool} takes no ${key}`);
        if (value !== null && prop.enum) assert.ok(prop.enum.includes(value), `${s.name}: \`${c.snippet}\` — ${key} must be one of ${prop.enum.join(", ")}`);
      }
      checked++;
    }
  }
  assert.ok(checked >= 20, `only ${checked} calls found: is the pattern still matching?`);
});

test("the guide tool offers every workflow as a topic, the instructions point to each, and each is a prompt", async () => {
  const guideTool = tools.find((t) => t.name === "guide")!;
  assert.deepEqual(schemas.get("guide")!.properties.topic.enum, skills.map((s) => s.name));
  const list = (await guideTool.run({}))[0].text!;
  const instructions = serverInstructions(skills);
  for (const s of skills) {
    assert.ok(list.includes(`- ${s.name}: `), s.name);
    assert.ok(instructions.includes(s.name), `instructions miss ${s.name}`);
    assert.equal((await guideTool.run({ topic: s.name }))[0].text, s.body);
  }
  const prompts = createPrompts(skills);
  assert.deepEqual(prompts.map((p) => p.name), skills.map((s) => s.name));
  assert.match(prompts[0].get({ task: "a hook for a 20 mm rail" }).messages[0].content.text, /^Use the scad-designer tools.*\n\nTask: a hook for a 20 mm rail\n\n# /s);
});

test("without skills there is no guide tool and the instructions are the plain ones", () => {
  const plain = createTools({ name: "stub" } as unknown as Engine);
  assert.ok(!plain.some((t) => t.name === "guide"));
  assert.ok(!serverInstructions([]).includes("guide {topic}"));
});
