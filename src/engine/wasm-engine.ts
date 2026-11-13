// The browser's own engine: OpenSCAD compiled to WebAssembly, in a worker (wasm.worker.ts). Nothing leaves the machine. A run that is cancelled terminates the worker — WebAssembly cannot be interrupted any other way — and the next run starts a fresh one.

import type { Engine, EngineInfo, EngineJob, EngineResult } from "./types";

export class WasmEngine implements Engine {
  readonly name = "wasm";
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (r: EngineResult) => void; reject: (e: Error) => void }>();

  /** `base` is the app's base URL; the build lives at <base>openscad/, libraries at <base>libraries/. */
  constructor(private readonly base: string) {}

  async info(): Promise<EngineInfo> {
    const res = await fetch(`${this.base}openscad/version.json`);
    // A dev server's SPA fallback answers a missing file with index.html and 200, hence the content-type check.
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json")) throw new Error("OpenSCAD WebAssembly build not installed (npm run fetch:openscad)");
    const v = (await res.json()) as { version?: string };
    return { name: this.name, ...(v.version ? { version: v.version } : {}) };
  }

  run(job: EngineJob, signal?: AbortSignal): Promise<EngineResult> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<EngineResult>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      signal?.addEventListener(
        "abort",
        () => {
          if (!this.pending.has(id)) return;
          this.reset(new Error("rendering cancelled"));
        },
        { once: true },
      );
      worker.postMessage({ id, base: this.base, job });
    });
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL("./wasm.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ id: number; result?: EngineResult; error?: string }>) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      this.pending.delete(e.data.id);
      if (e.data.result) p.resolve(e.data.result);
      else p.reject(new Error(e.data.error ?? "OpenSCAD failed"));
    };
    worker.onerror = (e) => this.reset(new Error(e.message || "OpenSCAD worker crashed"));
    this.worker = worker;
    return worker;
  }

  private reset(err: Error) {
    this.worker?.terminate();
    this.worker = null;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }
}
