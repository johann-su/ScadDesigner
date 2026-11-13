// Read a .scad project from disk the way OpenSCAD would see it: the main file plus every local file it reaches through include/use, and the files its import()/surface() calls name with a literal path. Library includes that don't resolve next to the including file (BOSL2/std.scad) are left for OpenSCAD to find on its OPENSCADPATH.
//
// Paths are kept relative to the deepest directory holding all of them, so `include <../common/util.scad>` still resolves once the files are mirrored into the engine's working directory.

import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { parseScad } from "@/core/scad/parse";
import type { Project } from "@/engine/pipeline";

const MAX_ASSET_BYTES = 200 * 1024 * 1024;
const ASSET_CALLS = new Set(["import", "surface"]);

export async function loadProjectFromDisk(mainPath: string): Promise<Project & { root: string }> {
  const main = resolve(mainPath);
  if (!existsSync(main)) throw new Error(`No such file: ${mainPath}`);
  const sources = new Map<string, string>();
  const assets = new Map<string, Uint8Array>();
  const queue = [main];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (sources.has(file)) continue;
    const src = await readFile(file, "utf8");
    sources.set(file, src);
    const parsed = parseScad(src);
    for (const inc of parsed.includes) {
      const candidate = resolve(dirname(file), inc.path);
      if (existsSync(candidate) && statSync(candidate).isFile()) queue.push(candidate);
    }
    for (const call of parsed.calls) {
      if (!ASSET_CALLS.has(call.name)) continue;
      const literal = /^\(\s*(?:file\s*=\s*)?"((?:[^"\\]|\\.)*)"/.exec(src.slice(call.argsStart, call.argsEnd));
      if (!literal) continue;
      const candidate = resolve(dirname(file), literal[1]);
      if (assets.has(candidate) || !existsSync(candidate)) continue;
      const st = statSync(candidate);
      if (st.isFile() && st.size <= MAX_ASSET_BYTES) assets.set(candidate, new Uint8Array(await readFile(candidate)));
    }
  }
  const root = commonDir([...sources.keys(), ...assets.keys()]);
  const rel = (p: string) => relative(root, p).split(sep).join("/");
  return {
    root,
    main: rel(main),
    files: Object.fromEntries([...sources].map(([p, s]) => [rel(p), s])),
    assets: Object.fromEntries([...assets].map(([p, b]) => [rel(p), b])),
  };
}

function commonDir(paths: string[]): string {
  let dir = dirname(paths[0]);
  for (const p of paths) {
    while (!(p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep))) {
      const up = dirname(dir);
      if (up === dir) return dir;
      dir = up;
    }
  }
  return dir;
}
