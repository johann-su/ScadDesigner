import { test } from "node:test";
import assert from "node:assert/strict";
import type { CatalogSession } from "./client";
import { afterSave, filenameForTitle, saveChoices } from "./session";

const base: CatalogSession = { returnUrl: "https://v.example/r/1", appName: null, model: null, file: null, modes: ["new", "add", "replace"], expiresAt: null };

test("started from the catalog's Apps page, the first save makes a new model", () => {
  assert.deepEqual(saveChoices(base), ["new"]);
});

test("with OpenSCAD source in the catalog, saving makes a new version of it", () => {
  const s = { ...base, model: { id: "m", title: "Clip" }, file: { id: "f", filename: "clip.scad" } };
  assert.deepEqual(saveChoices(s), ["replace", "new"]);
});

// Opened with a scan as the target: replacing the scan with code would lose the scan, so the source goes next to it (or into its own model).
test("with a mesh in the catalog, the source is added next to it", () => {
  const s = { ...base, model: { id: "m", title: "Bracket scan" }, file: { id: "f", filename: "scan.3mf" } };
  assert.deepEqual(saveChoices(s), ["add", "new"]);
});

test("only modes the catalog accepts right now are offered", () => {
  const s = { ...base, model: { id: "m", title: "Clip" }, file: { id: "f", filename: "clip.scad" }, modes: ["add" as const, "replace" as const] };
  assert.deepEqual(saveChoices(s), ["replace"]);
});

test("after a save, the next one replaces the source just saved", () => {
  const next = afterSave(base, {
    created: true,
    file: { id: "f1", filename: "clip.scad", kind: "model" },
    model: { id: "m1", title: "Clip", url: "https://v.example/models/m1" },
    returnUrl: "https://v.example/r/2",
  });
  assert.equal(next.returnUrl, "https://v.example/r/2");
  assert.deepEqual(next.file, { id: "f1", filename: "clip.scad" });
  assert.deepEqual(saveChoices(next), ["replace"]);
});

test("a new model's file is named after its title", () => {
  assert.equal(filenameForTitle("Cable clip (v2)", "main.scad"), "cable-clip-v2.scad");
  assert.equal(filenameForTitle("  ", "main.scad"), "main.scad");
});

// Without save-versions the catalog accepts only new models from a launch on an existing model; the workspace offers just that.
test("if the catalog only allows new models, that is the only choice", () => {
  const s = { ...base, model: { id: "m", title: "Clip" }, file: { id: "f", filename: "clip.scad" }, modes: ["new" as const] };
  assert.deepEqual(saveChoices(s), ["new"]);
});
