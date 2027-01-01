import { test } from "node:test";
import assert from "node:assert/strict";
import { jobFromWire, jobToWire, resultFromWire, resultToWire, validateJob } from "@/engine/wire";
import { checkProject, customizerParams, librariesUsed, renderProject } from "@/engine/pipeline";
import type { Engine, EngineJob } from "@/engine/types";

/** An engine that records the jobs it is given and renders nothing. */
function spy(): Engine & { jobs: EngineJob[] } {
  const jobs: EngineJob[] = [];
  return { name: "spy", jobs, run: async (job) => (jobs.push(job), { exitCode: 1, log: "", outputs: {}, ms: 0 }) };
}

test("every job the pipeline builds passes the render service's argument check", async () => {
  const engine = spy();
  const project = { files: { "main.scad": "include <BOSL2/std.scad>\ninclude <parts/lib.scad>\ncuboid(3);", "parts/lib.scad": "module x() cube(1);" }, main: "main.scad", assets: { "scan.stl": new Uint8Array(84) } };
  await renderProject(engine, project, { parameters: { width: 3, label: "a b", on: true } });
  await customizerParams(engine, project);
  await checkProject(engine, project);
  assert.equal(engine.jobs.length, 3);
  for (const job of engine.jobs) assert.doesNotThrow(() => validateJob(job));
  assert.deepEqual(engine.jobs[0].libraries, ["BOSL2"]);
});

test("the render service refuses arguments that could write or read outside the job", () => {
  const base: EngineJob = { files: { "main.scad": "cube(1);" }, args: ["main.scad", "-o", "out.3mf"], outputs: ["out.3mf"] };
  assert.doesNotThrow(() => validateJob(base));
  const bad: Partial<EngineJob>[] = [
    { args: ["main.scad", "-o", "../out.3mf"], outputs: ["../out.3mf"] },
    { args: ["main.scad", "-o", "/tmp/x.3mf"], outputs: ["/tmp/x.3mf"] },
    { args: ["main.scad", "-o", "elsewhere.3mf"] },
    { args: ["main.scad", "-D", "x=1"] },
    { args: ["/etc/passwd"] },
    { files: { "../escape.scad": "" } },
  ];
  for (const change of bad) assert.throws(() => validateJob({ ...base, ...change }), JSON.stringify(change));
});

test("jobs and results survive the trip through JSON, binary files included", () => {
  const job: EngineJob = { files: { "main.scad": "cube(1);", "scan.stl": Uint8Array.from([0, 255, 7]) }, args: ["main.scad", "-o", "out.3mf"], outputs: ["out.3mf"] };
  const back = jobFromWire(JSON.parse(JSON.stringify(jobToWire(job))));
  assert.deepEqual(back, job);
  const result = { exitCode: 0, log: "ok", ms: 3, outputs: { "out.3mf": Uint8Array.from([1, 2, 3]) } };
  assert.deepEqual(resultFromWire(JSON.parse(JSON.stringify(resultToWire(result)))), result);
});

test("libraries are the top folders of includes that are not project files", () => {
  const project = { files: { "a.scad": "use <MCAD/gears.scad>\ninclude <b.scad>\ninclude <BOSL2/std.scad>\nuse <sub/c.scad>", "b.scad": "", "sub/c.scad": "include <d.scad>", "sub/d.scad": "" }, main: "a.scad" };
  assert.deepEqual(librariesUsed(project, null), ["BOSL2", "MCAD"]);
});
