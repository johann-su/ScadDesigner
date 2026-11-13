// The native OpenSCAD behind HTTP, for the browser app. Mounted under /api by the Vite dev server when `openscad` is installed, or run on its own (npm run render-server; PORT, default 8790, on 127.0.0.1 only).
//
// It renders arbitrary code, so it stays on loopback, checks that browser requests come from its own origin (a JSON content type forces a CORS preflight that a foreign page cannot pass; the Origin check catches the rest), and accepts only the arguments the pipeline builds (validateJob).

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { NativeEngine } from "./native-engine";
import { jobFromWire, resultToWire, type WireJob } from "@/engine/wire";
import type { Engine } from "@/engine/types";

const MAX_BODY = 256 * 1024 * 1024;

export function createRenderHandler(engine: Engine & { info(): Promise<{ name: string; version?: string }> }, opts: { allowOrigins?: string[] } = {}) {
  let queue: Promise<unknown> = Promise.resolve();
  return async function handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    if (path !== "/engine" && path !== "/render") return false;
    const origin = req.headers.origin;
    if (origin && !sameOrigin(origin, req.headers.host) && !(opts.allowOrigins ?? []).includes(origin)) {
      send(res, 403, { error: "cross-origin requests are not accepted" });
      return true;
    }
    if (path === "/engine" && req.method === "GET") {
      send(res, 200, await engine.info());
      return true;
    }
    if (path === "/render" && req.method === "POST") {
      if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) {
        send(res, 415, { error: "expected application/json" });
        return true;
      }
      let job;
      try {
        job = jobFromWire(JSON.parse(await readBody(req)) as WireJob);
      } catch (err) {
        send(res, 400, { error: (err as Error).message });
        return true;
      }
      // One render at a time: OpenSCAD's Manifold backend already uses every core.
      const run = queue.then(() => engine.run(job));
      queue = run.catch(() => undefined);
      try {
        send(res, 200, resultToWire(await run));
      } catch (err) {
        send(res, 500, { error: (err as Error).message });
      }
      return true;
    }
    send(res, 405, { error: "method not allowed" });
    return true;
  };
}

function sameOrigin(origin: string, host: string | undefined): boolean {
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("request too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

// Standalone: npm run render-server
if (import.meta.url === `file://${process.argv[1]}`) {
  const engine = new NativeEngine();
  const handle = createRenderHandler(engine, { allowOrigins: (process.env.ALLOW_ORIGINS ?? "").split(",").filter(Boolean) });
  const port = Number(process.env.PORT ?? 8790);
  createServer(async (req, res) => {
    const path = (req.url ?? "/").split("?")[0].replace(/^\/api/, "");
    if (!(await handle(req, res, path))) send(res, 404, { error: "not found" });
  }).listen(port, "127.0.0.1", async () => {
    const info = await engine.info();
    console.log(`render service on http://127.0.0.1:${port}/api — OpenSCAD ${info.version ?? "not found (set OPENSCAD_BIN)"}`);
  });
}
