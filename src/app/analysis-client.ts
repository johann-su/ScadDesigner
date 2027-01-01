// Promise wrapper around analysis.worker.ts, and the one worker the app shares, kept in step with the latest render.

import type { AnalysisRequest } from "./analysis.worker";
import { useApp } from "./store";

export class AnalysisClient {
  private worker = new Worker(new URL("./analysis.worker.ts", import.meta.url), { type: "module" });
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  constructor() {
    this.worker.onmessage = (e: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      this.pending.delete(e.data.id);
      if (e.data.error !== undefined) p.reject(new Error(e.data.error));
      else p.resolve(e.data.result);
    };
  }

  call<T>(req: AnalysisRequest): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ id, req });
    });
  }
}

export const analysis = new AnalysisClient();

let synced: { seq: number; done: Promise<unknown> } | null = null;

/** Hand the worker the latest render, once per render however many callers ask. Requests sent after this resolve see it, since the worker answers in order. */
export function syncModel(): Promise<unknown> {
  const { render, renderSeq } = useApp.getState();
  if (synced?.seq === renderSeq) return synced.done;
  synced = { seq: renderSeq, done: analysis.call({ method: "setModel", mesh: render?.ok ? render.mesh : null, tags: render?.ok ? render.triTags : null }) };
  return synced.done;
}
