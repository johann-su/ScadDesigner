import { test } from "node:test";
import assert from "node:assert/strict";
import { describe, save, saveWithRecovery, type CatalogSession } from "./client";

const returnUrl = "https://vault.example.com/api/apps/return/grant-1";

// A stub catalog: answers each request from the list in order and records what was asked.
function stub(...answers: { status: number; body: unknown }[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchFn = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const next = answers.shift();
    if (!next) throw new Error("unexpected request");
    return new Response(JSON.stringify(next.body), { status: next.status, headers: { "Content-Type": "application/json" } });
  };
  return { calls, fetchFn };
}

const session: CatalogSession = { returnUrl, appName: "ScadDesigner", model: null, file: null, modes: ["new"], expiresAt: null };

test("describe reads the target and the modes the catalog accepts", async () => {
  const { fetchFn } = stub({
    status: 200,
    body: {
      version: 1,
      app: { name: "ScadDesigner" },
      model: { id: "m1", title: "Cable clip", url: "https://vault.example.com/models/m1" },
      file: { id: "f1", filename: "clip.scad" },
      modes: ["add", "replace", "teleport"],
      expiresAt: "2026-12-30T00:00:00.000Z",
      somethingNew: true,
    },
  });
  const result = await describe(returnUrl, fetchFn);
  assert.ok(!("status" in result));
  assert.equal(result.model?.title, "Cable clip");
  assert.deepEqual(result.file, { id: "f1", filename: "clip.scad" });
  // Unknown modes and fields are ignored: within version 1 the contract only grows.
  assert.deepEqual(result.modes, ["add", "replace"]);
});

test("a catalog that speaks another version is refused, not misread", async () => {
  const { fetchFn } = stub({ status: 200, body: { version: 2, model: null, modes: ["new"] } });
  const result = await describe(returnUrl, fetchFn);
  assert.ok("status" in result && result.code === "unsupported_version");
});

test("an expired link reports the catalog's error", async () => {
  const { fetchFn } = stub({ status: 401, body: { version: 1, code: "unauthorized", error: "expired" } });
  const result = await describe(returnUrl, fetchFn);
  assert.ok("status" in result);
  assert.equal(result.status, 401);
  assert.equal(result.code, "unauthorized");
});

test("a save POSTs the bytes with filename, mode and (for new) title, without cookies", async () => {
  const { calls, fetchFn } = stub({
    status: 201,
    body: { version: 1, created: true, file: { id: "f1", filename: "cable-clip.scad", kind: "model", size: 10 }, model: { id: "m1", title: "Cable clip" }, returnUrl: "https://vault.example.com/api/apps/return/grant-2" },
  });
  const result = await save(returnUrl, { filename: "cable-clip.scad", body: "cube(1);", mode: "new", title: " Cable clip " }, fetchFn);
  assert.ok(!("status" in result));
  assert.equal(result.created, true);
  assert.equal(result.returnUrl, "https://vault.example.com/api/apps/return/grant-2");
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get("filename"), "cable-clip.scad");
  assert.equal(url.searchParams.get("mode"), "new");
  assert.equal(url.searchParams.get("title"), "Cable clip");
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(calls[0].init?.credentials, "omit");
});

// The first save went through but its answer was lost; the retry is told which model the session already made and saves there as a new version instead of failing.
test("a repeat mode=new continues in the model the session already created", async () => {
  const { calls, fetchFn } = stub(
    {
      status: 409,
      body: { version: 1, code: "conflict", error: "already created", model: { id: "m1", title: "Cable clip" }, returnUrl: "https://vault.example.com/api/apps/return/grant-m1" },
    },
    {
      status: 201,
      body: { version: 1, created: false, file: { id: "f2", filename: "clip.scad", kind: "model" }, model: { id: "m1", title: "Cable clip" }, returnUrl: "https://vault.example.com/api/apps/return/grant-3" },
    },
  );
  const result = await saveWithRecovery(session, { filename: "clip.scad", body: "cube(2);", mode: "new", title: "Cable clip" }, fetchFn);
  assert.ok(!("status" in result));
  assert.equal(result.model.id, "m1");
  assert.equal(calls.length, 2);
  assert.ok(calls[1].url.startsWith("https://vault.example.com/api/apps/return/grant-m1?"));
  assert.equal(new URL(calls[1].url).searchParams.get("mode"), "replace");
});

test("other conflicts are reported as they are", async () => {
  const { calls, fetchFn } = stub({ status: 409, body: { version: 1, code: "conflict", error: "nothing to replace" } });
  const result = await saveWithRecovery({ ...session, modes: ["replace"] }, { filename: "a.scad", body: "x", mode: "replace" }, fetchFn);
  assert.ok("status" in result && result.status === 409);
  assert.equal(calls.length, 1);
});

test("an unreachable catalog is an error, not a throw", async () => {
  const result = await describe(returnUrl, async () => {
    throw new TypeError("Failed to fetch");
  });
  assert.ok("status" in result && result.code === "network");
});
