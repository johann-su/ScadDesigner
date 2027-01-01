import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { bundledLibraries, libraryPaths } from "@/node/libraries";

async function zips(): Promise<{ dir: string; cache: string }> {
  const dir = await mkdtemp(join(tmpdir(), "scad-designer-libs-"));
  await writeFile(join(dir, "Lib.zip"), zipSync({ "std.scad": strToU8("module thing() cube(1);"), "sub/util.scad": strToU8("x = 1;"), "../escape.scad": strToU8("bad") }));
  await writeFile(join(dir, "index.json"), JSON.stringify({ Lib: { tag: "v1" }, Gone: { tag: "v2" } }));
  return { dir, cache: await mkdtemp(join(tmpdir(), "scad-designer-cache-")) };
}

test("a bundled library is unpacked once into a folder OPENSCADPATH can point at, and reused", async () => {
  const { dir, cache } = await zips();
  const [root] = await libraryPaths(["Lib"], dir, cache);
  assert.equal(await readFile(join(root, "Lib", "std.scad"), "utf8"), "module thing() cube(1);");
  assert.ok(existsSync(join(root, "Lib", "sub", "util.scad")));
  // A path in the zip that climbs out is skipped.
  assert.ok(!existsSync(join(root, "escape.scad")) && !existsSync(join(cache, "escape.scad")));
  // Asked again, or many times at once, it is the same folder.
  const again = await Promise.all([1, 2, 3].map(() => libraryPaths(["Lib"], dir, cache)));
  assert.ok(again.every(([p]) => p === root));
});

test("a library without a zip is left to OpenSCAD's own search path; the list names only those with one", async () => {
  const { dir, cache } = await zips();
  assert.deepEqual(await libraryPaths(["Gone", "../x"], dir, cache), []);
  assert.deepEqual(bundledLibraries(dir), [{ name: "Lib", tag: "v1" }]);
  assert.deepEqual(bundledLibraries(join(dir, "nowhere")), []);
});
