// The local end of the bridge to a browser tab. The MCP server (stdio, started by the agent's client on this machine) listens here on 127.0.0.1; a ScadDesigner tab that connects gets the agent's tool calls and runs them itself, on its editor, its viewport and its OpenSCAD (src/app/agent-bridge.ts), so the agent works on exactly what the person sees. Nothing leaves this machine.
//
// What it guards: it listens on the loopback address only; a request must name this address as its Host (a page can't reach it through a domain it points here) and come from a local page or an origin listed in SCAD_DESIGNER_ORIGINS; one tab at a time (a new one takes over); and the tab may read or write a path only while running a call whose path argument it is — writing only for export_model — so a page never gets the disk to itself.
//
// The tab listens on an event stream (GET /agent) and answers with POST /agent/result; it asks for files with POST /agent/file.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Project } from "@/engine/pipeline";
import { fromBase64, toBase64 } from "@/workspace/mcp/host";

export const DEFAULT_AGENT_PORT = 7318;

/** Disk access for the tab's file requests. */
export interface BridgeFiles {
  read(path: string): Promise<{ path: string; bytes: Uint8Array }>;
  write(path: string, bytes: Uint8Array): Promise<string>;
  loadProject(path: string): Promise<{ main: string; root: string; project: Project }>;
}

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
}

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const MAX_BODY = 96 * 1024 * 1024;

export class TabBridge {
  private server: Server | null = null;
  private tab: { res: ServerResponse; origin: string; n: number } | null = null;
  private tabs = 0;
  private seq = 0;
  private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  /** The call the tab is running, whose path argument it may read or write. */
  private active: { key: string; name: string; args: Record<string, unknown> } | null = null;
  private keepAlive: ReturnType<typeof setInterval> | null = null;
  port: number | null = null;

  constructor(private readonly opts: { port?: number; origins?: string[]; files: BridgeFiles; version?: string; log?: (msg: string) => void }) {}

  /** Start listening; false when the port is taken (another server has it). */
  start(): Promise<boolean> {
    return new Promise((resolve) => {
      const server = createServer((req, res) => void this.handle(req, res));
      server.once("error", () => resolve(false));
      server.listen(this.opts.port ?? DEFAULT_AGENT_PORT, "127.0.0.1", () => {
        this.server = server;
        const addr = server.address();
        this.port = typeof addr === "object" && addr ? addr.port : null;
        this.keepAlive = setInterval(() => this.tab?.res.write(": keep-alive\n\n"), 15_000);
        resolve(true);
      });
    });
  }

  get connected(): boolean {
    return this.tab !== null;
  }

  get origin(): string | null {
    return this.tab?.origin ?? null;
  }

  /** Run a JSON-RPC tools/call in the tab; resolves with its JSON-RPC response. */
  forward(request: JsonRpcRequest, timeoutMs = 15 * 60_000): Promise<unknown> {
    const tab = this.tab;
    if (!tab) return Promise.reject(new Error("No ScadDesigner tab is connected."));
    const key = String(++this.seq);
    this.active = { key, name: request.params?.name ?? "", args: request.params?.arguments ?? {} };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.settle(key, new Error(`The ScadDesigner tab did not answer ${request.params?.name} within ${Math.round(timeoutMs / 1000)} s.`)), timeoutMs);
      this.pending.set(key, { resolve, reject, timer });
      tab.res.write(`event: call\ndata: ${JSON.stringify({ key, request })}\n\n`);
    });
  }

  close() {
    if (this.keepAlive) clearInterval(this.keepAlive);
    this.tab?.res.end();
    this.tab = null;
    for (const key of [...this.pending.keys()]) this.settle(key, new Error("The bridge closed."));
    this.server?.closeAllConnections?.();
    this.server?.close();
  }

  private settle(key: string, result: Error | { value: unknown }) {
    const p = this.pending.get(key);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(key);
    if (this.active?.key === key) this.active = null;
    if (result instanceof Error) p.reject(result);
    else p.resolve(result.value);
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const host = req.headers.host ?? "";
    const origin = typeof req.headers.origin === "string" ? req.headers.origin : "";
    const hostOk = this.port !== null && [`127.0.0.1:${this.port}`, `localhost:${this.port}`, `[::1]:${this.port}`].includes(host);
    const originOk = LOCAL_ORIGIN.test(origin) || (this.opts.origins ?? []).includes(origin);
    if (!hostOk || !originOk) {
      res.writeHead(403, { "content-type": "text/plain" }).end(!hostOk ? "Wrong host." : `Origin ${origin || "(none)"} is not allowed: open ScadDesigner from this machine, or list its address in SCAD_DESIGNER_ORIGINS.`);
      return;
    }
    const cors = { "access-control-allow-origin": origin, vary: "Origin" };
    if (req.method === "OPTIONS") {
      res.writeHead(204, { ...cors, "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "content-type", "access-control-allow-private-network": "true", "access-control-max-age": "600" }).end();
      return;
    }
    const url = new URL(req.url ?? "/", `http://${host}`);
    const send = (status: number, body: unknown) => res.writeHead(status, { ...cors, "content-type": "application/json" }).end(JSON.stringify(body));
    try {
      if (req.method === "GET" && url.pathname === "/agent/ping") return send(200, { name: "scad-designer", version: this.opts.version ?? null, connected: this.connected });
      if (req.method === "GET" && url.pathname === "/agent") return this.attach(req, res, origin, cors);
      if (req.method === "POST" && url.pathname === "/agent/result") {
        const body = (await readJson(req)) as { key?: string; response?: unknown };
        if (typeof body.key !== "string" || !this.pending.has(body.key)) return send(404, { error: "No such call." });
        this.settle(body.key, { value: body.response });
        return send(200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/agent/file") return send(200, await this.file((await readJson(req)) as Record<string, unknown>));
      return send(404, { error: "Not found." });
    } catch (err) {
      return send(400, { error: (err as Error).message });
    }
  }

  private attach(req: IncomingMessage, res: ServerResponse, origin: string, cors: Record<string, string>) {
    const old = this.tab;
    if (old) {
      old.res.write("event: replaced\ndata: {}\n\n");
      old.res.end();
    }
    const n = ++this.tabs;
    this.tab = { res, origin, n };
    res.writeHead(200, { ...cors, "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write(`event: hello\ndata: ${JSON.stringify({ name: "scad-designer", version: this.opts.version ?? null })}\n\n`);
    this.opts.log?.(`browser tab connected (${origin})`);
    req.on("close", () => {
      if (this.tab?.n !== n) return;
      this.tab = null;
      this.opts.log?.("browser tab disconnected");
      for (const key of [...this.pending.keys()]) this.settle(key, new Error("The ScadDesigner tab was closed or disconnected."));
    });
  }

  /** A file the tab needs for the call it is running: the path must be that call's path argument. */
  private async file(body: Record<string, unknown>) {
    const { call, op, path } = body;
    const active = this.active;
    if (!active || active.key !== call) throw new Error("Files are only available to the call being run.");
    if (typeof path !== "string" || path !== active.args.path) throw new Error(`${String(path)} is not the path ${active.name} was given.`);
    if (op === "read") {
      const f = await this.opts.files.read(path);
      return { path: f.path, base64: toBase64(f.bytes) };
    }
    if (op === "project") {
      const { main, root, project } = await this.opts.files.loadProject(path);
      return { main, root, files: project.files, projectMain: project.main, assets: Object.fromEntries(Object.entries(project.assets ?? {}).map(([k, v]) => [k, toBase64(v)])) };
    }
    if (op === "write") {
      if (active.name !== "export_model" || typeof body.base64 !== "string") throw new Error("Only export_model writes a file.");
      return { path: await this.opts.files.write(path, fromBase64(body.base64)) };
    }
    throw new Error(`Unknown file operation ${String(op)}.`);
  }
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("Too large."));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        reject(new Error("Not JSON."));
      }
    });
    req.on("error", reject);
  });
}
