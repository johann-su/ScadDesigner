// OpenSCAD's official WebAssembly build, run as a command-line program inside a worker: write the job's files into the in-memory file system, call main with the arguments, read the outputs back. The module is compiled once and instantiated afresh for every run, because OpenSCAD's globals are not meant to survive a second main(). Bundled libraries (BOSL2) are fetched as zips on first use and mounted under /libraries, which OPENSCADPATH points at.

import { unzipSync } from "fflate";
import type { EngineJob, EngineResult } from "./types";

interface EmscriptenFS {
  mkdir(path: string): void;
  chdir(path: string): void;
  writeFile(path: string, data: string | Uint8Array): void;
  readFile(path: string): Uint8Array;
  analyzePath(path: string): { exists: boolean };
}

interface OpenSCADInstance {
  FS: EmscriptenFS;
  ENV: Record<string, string>;
  callMain(args: string[]): number;
}

type OpenSCADFactory = (options: Record<string, unknown>) => Promise<OpenSCADInstance>;

interface RunMessage {
  id: number;
  base: string;
  job: EngineJob;
}

const ctx = self as unknown as { postMessage(msg: unknown, transfer?: Transferable[]): void; onmessage: ((e: MessageEvent<RunMessage>) => void) | null };

let factory: Promise<OpenSCADFactory> | null = null;
let compiled: Promise<WebAssembly.Module> | null = null;
const libraries = new Map<string, Promise<Record<string, Uint8Array> | null>>();

function library(base: string, name: string) {
  if (!libraries.has(name)) {
    libraries.set(
      name,
      fetch(`${base}libraries/${encodeURIComponent(name)}.zip`)
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .then((buf) => (buf ? unzipSync(new Uint8Array(buf)) : null))
        .catch(() => null),
    );
  }
  return libraries.get(name)!;
}

function mkdirs(fs: EmscriptenFS, path: string) {
  const parts = path.split("/").filter(Boolean);
  let cur = "";
  for (const part of parts.slice(0, -1)) {
    cur += `/${part}`;
    if (!fs.analyzePath(cur).exists) fs.mkdir(cur);
  }
}

ctx.onmessage = async (e) => {
  const { id, base, job } = e.data;
  const started = performance.now();
  try {
    factory ??= import(/* @vite-ignore */ `${base}openscad/openscad.js`).then((m) => m.default as OpenSCADFactory);
    compiled ??= WebAssembly.compileStreaming(fetch(`${base}openscad/openscad.wasm`));
    const [make, module] = await Promise.all([factory, compiled]);
    let log = "";
    const instance = await make({
      noInitialRun: true,
      print: (s: string) => (log += `${s}\n`),
      printErr: (s: string) => (log += `${s}\n`),
      instantiateWasm: (imports: WebAssembly.Imports, done: (i: WebAssembly.Instance, m: WebAssembly.Module) => void) => {
        WebAssembly.instantiate(module, imports).then((inst) => done(inst, module));
        return {};
      },
    });
    const fs = instance.FS;

    for (const name of job.libraries ?? []) {
      const files = await library(base, name);
      if (!files) continue;
      for (const [rel, data] of Object.entries(files)) {
        const path = `/libraries/${name}/${rel}`;
        mkdirs(fs, path);
        fs.writeFile(path, data);
      }
    }
    instance.ENV.OPENSCADPATH = "/libraries";

    fs.mkdir("/work");
    for (const [rel, content] of Object.entries(job.files)) {
      const path = `/work/${rel}`;
      mkdirs(fs, path);
      fs.writeFile(path, content);
    }
    fs.chdir("/work");

    let exitCode: number;
    try {
      exitCode = instance.callMain(job.args);
    } catch (err) {
      // Emscripten reports exit() by throwing an ExitStatus carrying the code.
      const status = (err as { status?: number }).status;
      if (typeof status !== "number") throw err;
      exitCode = status;
    }

    const outputs: Record<string, Uint8Array> = {};
    for (const rel of job.outputs) {
      const path = `/work/${rel}`;
      if (fs.analyzePath(path).exists) outputs[rel] = fs.readFile(path);
    }
    const result: EngineResult = { exitCode, log: log.replaceAll("/work/", ""), outputs, ms: performance.now() - started };
    ctx.postMessage({ id, result }, Object.values(outputs).map((b) => b.buffer as ArrayBuffer));
  } catch (err) {
    ctx.postMessage({ id, error: (err as Error)?.message ?? String(err) });
  }
};
