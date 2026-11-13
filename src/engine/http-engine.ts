// An engine on the other end of HTTP: the dev server's native OpenSCAD (/api), or a standalone render service (npm run render-server). Native renders are much faster than WebAssembly on heavy models — Manifold uses every core — at the price of needing a server.

import type { Engine, EngineInfo, EngineJob, EngineResult } from "./types";
import { jobToWire, resultFromWire, type WireResult } from "./wire";

export class HttpEngine implements Engine {
  readonly name = "native";

  constructor(private readonly base: string) {}

  async info(): Promise<EngineInfo> {
    const res = await fetch(`${this.base}/engine`);
    if (!res.ok) throw new Error(`render service: HTTP ${res.status}`);
    return (await res.json()) as EngineInfo;
  }

  async run(job: EngineJob, signal?: AbortSignal): Promise<EngineResult> {
    const res = await fetch(`${this.base}/render`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(jobToWire(job)),
      signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`render service: HTTP ${res.status} ${text.slice(0, 200)}`);
    }
    return resultFromWire((await res.json()) as WireResult);
  }
}

/** Ask a render service whether it is there and which OpenSCAD it runs; null when it isn't. */
export async function probeHttpEngine(base: string): Promise<EngineInfo | null> {
  try {
    const info = await new HttpEngine(base).info();
    return info.version ? info : null;
  } catch {
    return null;
  }
}
