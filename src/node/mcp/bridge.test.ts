import { test } from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { TabBridge, type BridgeFiles } from "@/node/mcp/bridge";

const LOCAL = "http://localhost:5173";

function bridgeWith(opts: { origins?: string[]; port?: number } = {}) {
  const written: Record<string, number> = {};
  const files: BridgeFiles = {
    read: async (path) => ({ path, bytes: new TextEncoder().encode(`bytes of ${path}`) }),
    write: async (path, bytes) => {
      written[path] = bytes.length;
      return path;
    },
    loadProject: async (path) => ({ main: path, root: "/p", project: { files: { "a.scad": "cube(1);" }, main: "a.scad" } }),
  };
  return { bridge: new TabBridge({ port: 0, ...opts, files }), written };
}

function call(port: number, method: string, path: string, opts: { origin?: string; host?: string; body?: unknown } = {}): Promise<{ status: number; body: string; headers: IncomingMessage["headers"] }> {
  return new Promise((resolve, reject) => {
    const data = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const req = httpRequest({ host: "127.0.0.1", port, method, path, headers: { host: opts.host ?? `127.0.0.1:${port}`, ...(opts.origin !== "" ? { origin: opts.origin ?? LOCAL } : {}), ...(data ? { "content-type": "application/json" } : {}) } }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode!, body, headers: res.headers }));
    });
    req.on("error", reject);
    req.end(data);
  });
}

/** A tab: the event stream, with the events it got. */
function tab(port: number, origin = LOCAL) {
  const events: { event: string; data: any }[] = [];
  const waiters: (() => void)[] = [];
  let closed = false;
  const req = httpRequest({ host: "127.0.0.1", port, path: "/agent", headers: { host: `127.0.0.1:${port}`, origin } }, (res) => {
    let buf = "";
    res.on("data", (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const event = block.match(/^event: (.*)$/m)?.[1];
        const data = block.match(/^data: (.*)$/m)?.[1];
        if (event) events.push({ event, data: data ? JSON.parse(data) : null });
        waiters.splice(0).forEach((w) => w());
      }
    });
    res.on("end", () => {
      closed = true;
      waiters.splice(0).forEach((w) => w());
    });
  });
  req.end();
  const next = async (name: string) => {
    for (;;) {
      const found = events.find((e) => e.event === name);
      if (found) {
        events.splice(events.indexOf(found), 1);
        return found.data;
      }
      if (closed) throw new Error(`stream ended before ${name}`);
      await new Promise<void>((r) => waiters.push(r));
    }
  };
  return { next, close: () => req.destroy(), get closed() { return closed; } };
}

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
};

test("a connected tab gets the agent's call and its answer comes back; a second tab takes over and the first is told", async () => {
  const { bridge } = bridgeWith();
  assert.equal(await bridge.start(), true);
  const port = bridge.port!;
  try {
    const first = tab(port);
    await first.next("hello");
    await until(() => bridge.connected);
    const answer = bridge.forward({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "render", arguments: {} } });
    const { key, request } = await first.next("call");
    assert.deepEqual(request, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "render", arguments: {} } });
    assert.equal((await call(port, "POST", "/agent/result", { body: { key, response: { jsonrpc: "2.0", id: 7, result: { content: [] } } } })).status, 200);
    assert.deepEqual(await answer, { jsonrpc: "2.0", id: 7, result: { content: [] } });
    const second = tab(port);
    await second.next("hello");
    await first.next("replaced");
    await until(() => first.closed);
    assert.equal(bridge.connected, true);
    second.close();
  } finally {
    bridge.close();
  }
});

test("a page from another origin, or a request naming another host, is refused; this machine's pages and listed origins are let in", async () => {
  const { bridge } = bridgeWith({ origins: ["https://scad.example.lan"] });
  await bridge.start();
  const port = bridge.port!;
  try {
    assert.equal((await call(port, "GET", "/agent/ping", { origin: "https://evil.example" })).status, 403);
    assert.equal((await call(port, "GET", "/agent/ping", { origin: "" })).status, 403);
    // A page reaching this port through a name it points at 127.0.0.1 still says that name.
    assert.equal((await call(port, "GET", "/agent/ping", { host: `attacker.example:${port}` })).status, 403);
    const ok = await call(port, "GET", "/agent/ping", { origin: "http://127.0.0.1:4173" });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers["access-control-allow-origin"], "http://127.0.0.1:4173");
    assert.equal((await call(port, "GET", "/agent/ping", { origin: "https://scad.example.lan" })).status, 200);
    const preflight = await call(port, "OPTIONS", "/agent/result", { origin: "https://scad.example.lan" });
    assert.deepEqual([preflight.status, preflight.headers["access-control-allow-private-network"]], [204, "true"]);
  } finally {
    bridge.close();
  }
});

test("the tab may read only the path of the call it is running, and write only for export_model", async () => {
  const { bridge, written } = bridgeWith();
  await bridge.start();
  const port = bridge.port!;
  try {
    const t = tab(port);
    await t.next("hello");
    await until(() => bridge.connected);
    // No call running: nothing.
    assert.equal((await call(port, "POST", "/agent/file", { body: { call: "1", op: "read", path: "/etc/passwd" } })).status, 400);
    const opening = bridge.forward({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "open_target", arguments: { path: "/parts/bracket.stl" } } });
    const { key } = await t.next("call");
    const other = await call(port, "POST", "/agent/file", { body: { call: key, op: "read", path: "/etc/passwd" } });
    assert.match(other.body, /is not the path open_target was given/);
    const read = JSON.parse((await call(port, "POST", "/agent/file", { body: { call: key, op: "read", path: "/parts/bracket.stl" } })).body);
    assert.equal(Buffer.from(read.base64, "base64").toString(), "bytes of /parts/bracket.stl");
    assert.match((await call(port, "POST", "/agent/file", { body: { call: key, op: "write", path: "/parts/bracket.stl", base64: "AAAA" } })).body, /Only export_model writes/);
    await call(port, "POST", "/agent/result", { body: { key, response: {} } });
    await opening;
    // Once answered, the call's path is closed again.
    assert.equal((await call(port, "POST", "/agent/file", { body: { call: key, op: "read", path: "/parts/bracket.stl" } })).status, 400);
    const exporting = bridge.forward({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "export_model", arguments: { path: "/out/part.stl" } } });
    const exp = await t.next("call");
    assert.equal((await call(port, "POST", "/agent/file", { body: { call: exp.key, op: "write", path: "/out/part.stl", base64: "AAAA" } })).status, 200);
    assert.deepEqual(written, { "/out/part.stl": 3 });
    await call(port, "POST", "/agent/result", { body: { key: exp.key, response: {} } });
    await exporting;
    t.close();
  } finally {
    bridge.close();
  }
});

test("a tab that goes away fails the call it was running; with none, forward refuses at once", async () => {
  const { bridge } = bridgeWith();
  await bridge.start();
  const port = bridge.port!;
  try {
    await assert.rejects(bridge.forward({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "status" } }), /No ScadDesigner tab is connected/);
    const t = tab(port);
    await t.next("hello");
    await until(() => bridge.connected);
    const pending = bridge.forward({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "render" } });
    await t.next("call");
    t.close();
    await assert.rejects(pending, /closed or disconnected/);
    assert.equal(bridge.connected, false);
  } finally {
    bridge.close();
  }
});

test("a second server finds the port taken and says so", async () => {
  const { bridge } = bridgeWith();
  await bridge.start();
  const { bridge: taken } = bridgeWith({ port: bridge.port! });
  try {
    assert.equal(await taken.start(), false);
  } finally {
    taken.close();
    bridge.close();
  }
});
