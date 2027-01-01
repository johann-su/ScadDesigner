// The tools' host when they run headless, on this machine: the project is a .scad file on disk or code passed as source, and paths are read and written directly.

import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadProjectFromDisk } from "@/node/project-files";
import type { ToolHost } from "@/workspace/mcp/host";
import { ToolError } from "@/workspace/mcp/protocol";
import { ProjectSession } from "./project-session";

export function nodeHost(opts: { where?: () => string } = {}): ToolHost {
  return {
    session: new ProjectSession(),
    get where() {
      return opts.where?.() ?? "headless, with this machine's OpenSCAD";
    },
    async readFile(path) {
      const abs = resolve(path);
      const bytes = await readFile(abs).catch(() => {
        throw new ToolError(`Cannot read ${abs}`);
      });
      return { path: abs, bytes: new Uint8Array(bytes) };
    },
    async writeFile(path, bytes) {
      const abs = resolve(path);
      await writeFile(abs, bytes);
      return abs;
    },
    async loadProject(path) {
      const main = resolve(path);
      const loaded = await loadProjectFromDisk(main).catch((err: Error) => {
        throw new ToolError(err.message);
      });
      const { root, ...project } = loaded;
      return { main, root, project };
    },
  };
}
