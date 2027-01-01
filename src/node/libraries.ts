// The bundled OpenSCAD libraries for the native engine: the same pinned zips the browser mounts (public/libraries/<name>.zip, fetched by `npm run fetch:openscad`), unpacked once into a cache folder and put first on OPENSCADPATH. So a render with the native engine — the MCP tools, the dev server, the render service — uses the very BOSL2 the WebAssembly engine does, whatever is installed on the machine, and both give the same numbers.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";

/** Where `npm run fetch:openscad` puts the library zips. */
export const LIBRARY_ZIPS = fileURLToPath(new URL("../../public/libraries/", import.meta.url));

const CACHE = join(tmpdir(), "scad-designer-libraries");
const unpacked = new Map<string, Promise<string | null>>();

/** The bundled libraries there are, with their pinned versions. */
export function bundledLibraries(dir = LIBRARY_ZIPS): { name: string; tag?: string }[] {
  let index: Record<string, { tag?: string }> = {};
  try {
    index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
  } catch {
    // No index: the zips alone still count.
  }
  const names = new Set(Object.keys(index).filter((n) => existsSync(join(dir, `${n}.zip`))));
  return [...names].sort().map((name) => ({ name, ...(index[name]?.tag ? { tag: index[name].tag } : {}) }));
}

/** The folders to put on OPENSCADPATH for these libraries (each holds a folder named after its library), unpacking each zip on first use. A library without a zip is left to OpenSCAD's own search path. */
export async function libraryPaths(names: readonly string[], dir = LIBRARY_ZIPS, cache = CACHE): Promise<string[]> {
  const paths = await Promise.all(names.filter((n) => /^[\w.-]+$/.test(n)).map((n) => unpack(n, dir, cache)));
  return paths.filter((p): p is string => p !== null);
}

function unpack(name: string, dir: string, cache: string): Promise<string | null> {
  const zip = join(dir, `${name}.zip`);
  const key = `${cache}\u0000${zip}`;
  let done = unpacked.get(key);
  if (!done) {
    done = unpackZip(name, zip, cache).catch(() => null);
    unpacked.set(key, done);
  }
  return done;
}

async function unpackZip(name: string, zip: string, cache: string): Promise<string | null> {
  if (!existsSync(zip)) return null;
  const bytes = new Uint8Array(await readFile(zip));
  // Keyed by the zip's content: a newer fetch unpacks afresh, the same one is reused across runs.
  const root = join(cache, `${name}-${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}`);
  if (existsSync(join(root, name))) return root;
  // Unpacked beside it and moved into place whole, so a render running at the same time never sees half a library.
  const staging = `${root}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  try {
    for (const [rel, data] of Object.entries(unzipSync(bytes))) {
      if (rel.endsWith("/")) continue;
      const clean = normalize(rel);
      if (clean.startsWith("..") || clean.startsWith("/")) continue;
      const target = join(staging, name, clean);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data);
    }
    await rename(staging, root).catch(async (err) => {
      // Another process got there first: theirs is as good.
      if (!existsSync(join(root, name))) throw err;
    });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return root;
}
