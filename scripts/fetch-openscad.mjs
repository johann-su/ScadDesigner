// Fetch the OpenSCAD WebAssembly build (official snapshot from files.openscad.org) into public/openscad/, and BOSL2 into public/libraries/BOSL2.zip, both pinned and checksum-verified. Run once after `npm install`: npm run fetch:openscad
//
// The wasm build is GPL (OpenSCAD) and is not committed; it is served as a separate file and run as a separate program in a worker. Snapshots are pruned from files.openscad.org after a while — when the pinned one is gone, pick a newer *-WebAssembly-web.zip from https://files.openscad.org/snapshots/ and update VERSION and SHA256 (its .sha256 file sits next to it).

import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync, zipSync } from "fflate";

// CI runs the native tests on the Linux AppImage of this same snapshot: bump OPENSCAD_VERSION and OPENSCAD_SHA256 in .github/workflows/ci.yml with it.
const OPENSCAD = {
  version: "2026.11.12",
  url: "https://files.openscad.org/snapshots/OpenSCAD-2026.11.12-WebAssembly-web.zip",
  sha256: "2d9cccd2bda9593a1208a7b5b12a45be72b78eb9a4226ef8d3d3f74a139f733e",
};

const BOSL2 = {
  tag: "v2.0.747",
  url: "https://github.com/BelfrySCAD/BOSL2/archive/refs/tags/v2.0.747.zip",
  // Over the files kept (path, NUL, bytes, NUL, sorted by path) rather than the archive: GitHub doesn't promise its tag archives stay byte-identical, the files in them do.
  contentSha256: "a902c8c851cbe65493971002371c7864faeb69ad47a862cb6d2f760c418ff87b",
};

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

async function download(url) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function fetchOpenscad() {
  process.stdout.write(`OpenSCAD ${OPENSCAD.version} (WebAssembly)… `);
  const zip = await download(OPENSCAD.url);
  const sha = createHash("sha256").update(zip).digest("hex");
  if (sha !== OPENSCAD.sha256) throw new Error(`checksum mismatch for ${OPENSCAD.url}: got ${sha}`);
  const files = unzipSync(zip);
  const out = join(root, "public/openscad");
  await mkdir(out, { recursive: true });
  for (const name of ["openscad.js", "openscad.wasm"]) {
    if (!files[name]) throw new Error(`${name} missing from the archive`);
    await writeFile(join(out, name), files[name]);
  }
  await writeFile(join(out, "version.json"), JSON.stringify({ version: OPENSCAD.version, source: OPENSCAD.url, sha256: OPENSCAD.sha256 }, null, 2));
  console.log("done");
}

async function fetchBosl2() {
  process.stdout.write(`BOSL2 ${BOSL2.tag}… `);
  const files = unzipSync(await download(BOSL2.url));
  // The archive's top folder is BOSL2-<version>/; OpenSCAD code includes <BOSL2/...>.
  const scad = {};
  for (const [name, data] of Object.entries(files)) {
    const rel = name.replace(/^[^/]+\//, "");
    if (rel.endsWith(".scad") && !rel.startsWith("tests/") && !rel.startsWith("examples/")) scad[rel] = data;
    if (rel === "LICENSE") scad[rel] = data;
  }
  const digest = createHash("sha256");
  for (const rel of Object.keys(scad).sort()) digest.update(rel).update("\0").update(scad[rel]).update("\0");
  const sha = digest.digest("hex");
  if (sha !== BOSL2.contentSha256) throw new Error(`checksum mismatch for ${BOSL2.url}: its files hash to ${sha}`);
  const out = join(root, "public/libraries");
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "BOSL2.zip"), zipSync(scad, { level: 6 }));
  await writeFile(join(out, "index.json"), JSON.stringify({ BOSL2: { tag: BOSL2.tag, source: BOSL2.url, license: "BSD-2-Clause", contentSha256: sha } }, null, 2));
  console.log(`done (${Object.keys(scad).length} files)`);
}

await fetchOpenscad();
await fetchBosl2();
