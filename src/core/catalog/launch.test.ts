import { test } from "node:test";
import assert from "node:assert/strict";
import { fileNameFromUrl, readLaunch, roleForFile } from "./launch";

const fileUrl = "https://vault.example.com/api/files/abc/123.sig/Cable%20clip.scad";
const returnUrl = "https://vault.example.com/api/apps/return/eyJ.sig";

test("a catalog launch reads #open and #save", () => {
  const hash = `#open=${encodeURIComponent(fileUrl)}&save=${encodeURIComponent(returnUrl)}`;
  const { launch } = readLaunch({ hash, search: "" });
  assert.deepEqual(launch, { openUrl: fileUrl, returnUrl });
});

// The save link is a credential: it must not stay in the address bar, history or a bookmark. Other parameters survive.
test("the launch parameters are removed from the address, others kept", () => {
  const { hash, search } = readLaunch({
    hash: `#save=${encodeURIComponent(returnUrl)}&view=top`,
    search: `?open=${encodeURIComponent(fileUrl)}`,
  });
  assert.equal(hash, "#view=top");
  assert.equal(search, "");
});

test("a query string works too, and non-http links are ignored", () => {
  const { launch } = readLaunch({ hash: "", search: `?save=${encodeURIComponent(returnUrl)}&open=javascript:alert(1)` });
  assert.deepEqual(launch, { openUrl: null, returnUrl });
  assert.deepEqual(readLaunch({ hash: "", search: "" }).launch, { openUrl: null, returnUrl: null });
});

// The catalog's file links end in the filename; that is how ScadDesigner names (and picks a parser for) what it opened.
test("the opened file is named after the link's last path segment", () => {
  assert.equal(fileNameFromUrl(fileUrl), "Cable clip.scad");
});

test("a .scad becomes the source, a mesh the target, anything else is refused", () => {
  assert.equal(roleForFile("clip.SCAD"), "source");
  assert.equal(roleForFile("scan.3mf"), "target");
  assert.equal(roleForFile("scan.stl"), "target");
  assert.equal(roleForFile("part.step"), null);
});
