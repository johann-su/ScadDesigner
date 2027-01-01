import { test } from "node:test";
import assert from "node:assert/strict";
import { guide, parseSkill, SkillError, skillPrompt, workflowIndex } from "@/workspace/skills";

const SKILL = `---
name: measure-part
description: "Measure a part. Use for sizes."
---

# Measure a part

Cut a section.
`;

test("a skill is its frontmatter's name and description, its first heading as title, and the rest as body", () => {
  const s = parseSkill(SKILL, "measure-part");
  assert.deepEqual(s, { name: "measure-part", title: "Measure a part", description: "Measure a part. Use for sizes.", body: "# Measure a part\n\nCut a section." });
});

test("a skill without frontmatter, without a description, or named unlike its directory is refused", () => {
  assert.throws(() => parseSkill("# Just a heading", "x"), SkillError);
  assert.throws(() => parseSkill("---\nname: x\n---\nbody", "x"), /description/);
  assert.throws(() => parseSkill(SKILL, "other-name"), /directory/);
});

test("the guide lists the topics without one, gives a topic's body with one, and names the topics for an unknown one", () => {
  const skills = [parseSkill(SKILL, "measure-part")];
  assert.match(guide(skills), /^Workflows.*\n- measure-part: Measure a part\. Measure a part\. Use for sizes\.$/);
  assert.equal(guide(skills, "measure-part"), skills[0].body);
  assert.throws(() => guide(skills, "nope"), /Topics: measure-part/);
});

test("a prompt puts the person's task before the workflow, and leaves it out when there is none", () => {
  const s = parseSkill(SKILL, "measure-part");
  const withTask = skillPrompt(s, "  how thick is the floor?  ");
  assert.ok(withTask.indexOf("Task: how thick is the floor?") < withTask.indexOf("# Measure a part"));
  assert.ok(!skillPrompt(s).includes("Task:"));
  assert.ok(!skillPrompt(s, "   ").includes("Task:"));
});

test("the instructions' workflow index names every topic, and is empty without skills", () => {
  assert.equal(workflowIndex([]), "");
  assert.match(workflowIndex([parseSkill(SKILL, "measure-part")]), /guide \{topic\}.*measure-part \(measure a part\)/);
});
