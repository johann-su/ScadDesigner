// The agent's workflows (skills/<name>/SKILL.md) as an MCP server hands them out: each is a prompt a person can pick in their client, and a topic of the guide tool the model can read when it needs it. An LLM connected over MCP gets no skill files, so this is how the workflows reach it; Claude Code reads the same files as skills during development.
//
// A SKILL.md is YAML-ish frontmatter (name, description — one line each) and a Markdown body whose first "# " heading is its title.

export interface Skill {
  /** The directory name: "recreate-mesh". */
  name: string;
  /** From the body's first heading: "Recreate a mesh in OpenSCAD". */
  title: string;
  /** When to use it, from the frontmatter. */
  description: string;
  /** The instructions, without the frontmatter. */
  body: string;
}

export class SkillError extends Error {}

export function parseSkill(markdown: string, dirName: string): Skill {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(markdown);
  if (!m) throw new SkillError(`${dirName}/SKILL.md has no frontmatter (--- name, description ---).`);
  const fields = new Map<string, string>();
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([a-z][a-z_-]*):\s*(.*)$/.exec(line);
    if (kv) fields.set(kv[1], unquote(kv[2].trim()));
  }
  const name = fields.get("name");
  const description = fields.get("description");
  if (!name || !description) throw new SkillError(`${dirName}/SKILL.md needs a name and a description in its frontmatter.`);
  if (name !== dirName) throw new SkillError(`${dirName}/SKILL.md is named "${name}"; a skill's name is its directory's.`);
  const body = markdown.slice(m[0].length).trim();
  const title = /^#\s+(.+)$/m.exec(body)?.[1].trim() ?? name;
  return { name, title, description, body };
}

/** The guide tool's answer: the list of topics, or one topic's instructions. */
export function guide(skills: readonly Skill[], topic?: string): string {
  if (topic === undefined || topic === "") {
    return [
      "Workflows — call guide with a topic to read one before you start:",
      ...skills.map((s) => `- ${s.name}: ${s.title}. ${s.description}`),
    ].join("\n");
  }
  const skill = skills.find((s) => s.name === topic);
  if (!skill) throw new SkillError(`There is no guide topic "${topic}". Topics: ${skills.map((s) => s.name).join(", ")}.`);
  return skill.body;
}

/** The text of the prompt for a workflow: the instructions, with the person's task in front when they gave one. */
export function skillPrompt(skill: Skill, task?: string): string {
  const intro = `Use the scad-designer tools and follow this workflow.`;
  return [intro, task?.trim() ? `Task: ${task.trim()}` : "", skill.body].filter(Boolean).join("\n\n");
}

/** The lines of the server instructions that point to the workflows. */
export function workflowIndex(skills: readonly Skill[]): string {
  if (skills.length === 0) return "";
  return `Workflows: before a task, read the one it needs with guide {topic} — ${skills.map((s) => `${s.name} (${s.title.charAt(0).toLowerCase()}${s.title.slice(1)})`).join(", ")}.`;
}

function unquote(v: string): string {
  return (v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")) ? v.slice(1, -1) : v;
}
