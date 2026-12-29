import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readLaunch } from "./launch";

// The manifest a catalog installs ScadDesigner from (public/print-vault-app.json) must hand over exactly the links readLaunch reads, or a catalog launch would open an empty workspace with no way to save.
const manifest = JSON.parse(readFileSync(new URL("../../../public/print-vault-app.json", import.meta.url), "utf8"));

function launchFrom(template: string) {
  const fileUrl = "https://vault.example/api/files/f/t/part.scad";
  const returnUrl = "https://vault.example/api/apps/return/g";
  const url = new URL(
    template.replace("{fileUrl}", encodeURIComponent(fileUrl)).replace("{returnUrl}", encodeURIComponent(returnUrl)),
    "https://scad.example/print-vault-app.json",
  );
  return { launch: readLaunch({ hash: url.hash, search: url.search }).launch, fileUrl, returnUrl, url };
}

test("the start URL hands over a save link and stays relative, so any deployment describes itself", () => {
  const { launch, returnUrl, url } = launchFrom(manifest.start.url);
  assert.deepEqual(launch, { openUrl: null, returnUrl });
  assert.equal(url.origin, "https://scad.example");
  assert.ok(!/^https?:/.test(manifest.start.url));
});

test("the open URL hands over the file and the save link", () => {
  const { launch, fileUrl, returnUrl } = launchFrom(manifest.open.url);
  assert.deepEqual(launch, { openUrl: fileUrl, returnUrl });
  assert.deepEqual(manifest.open.extensions, [".scad", ".3mf"]);
});

// Saving onto models that existed before (a new version of a catalog .scad, or source next to a scan) is optional, so an admin can allow only new models; saveChoices then offers "new" alone.
test("it asks for what it needs to start and open, and leaves changing existing models optional", () => {
  assert.equal(manifest.manifestVersion, 1);
  assert.equal(manifest.contract, 1);
  assert.deepEqual(manifest.permissions, ["open-files", "create-models"]);
  assert.deepEqual(manifest.optionalPermissions, ["save-versions"]);
});

// Catalog admins see the manifest's version on the app's page and in "From version 0.1.0 to 0.2.0", so a release bumps it together with package.json.
test("the manifest states the same version as package.json", () => {
  const pkg = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
  assert.equal(manifest.version, pkg.version);
});
