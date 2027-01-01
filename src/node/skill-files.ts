// The workflows in skills/*/SKILL.md, read from disk for the MCP server. A missing or unreadable directory gives no skills (the tools still work); a SKILL.md that doesn't parse is an error, so a broken skill is found when the server starts rather than by the model.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSkill, type Skill } from "@/workspace/skills";

/** The repository's skills directory. */
export const SKILLS_DIR = fileURLToPath(new URL("../../skills/", import.meta.url));

export function loadSkills(dir = SKILLS_DIR): Skill[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, "SKILL.md")))
    .map((e) => parseSkill(readFileSync(join(dir, e.name, "SKILL.md"), "utf8"), e.name))
    .sort((a, b) => a.name.localeCompare(b.name));
}
