// The browser end of the bridge to an agent: this tab connects to the agent's MCP server on this machine (src/node/mcp/bridge.ts) and runs its tool calls here (agent-tools.ts, loaded on connecting, so a tab that never connects doesn't download them). Paths the agent gives (render { path }, open_target, export_model) are read and written by the server, which allows only the path of the call being run.

import { useApp } from "./store";
import { SessionError } from "@/workspace/mcp/host";

const get = useApp.getState;
const set = useApp.setState;
const STORED = "scad-designer.agent";

let source: EventSource | null = null;
let base = "";
let currentKey: string | null = null;
let queue = Promise.resolve();
let tools: Promise<{ handle: (line: string) => Promise<unknown>; sync: () => void }> | null = null;

async function fileOp(op: "read" | "write" | "project", path: string, base64?: string) {
  const res = await fetch(`${base}/agent/file`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ call: currentKey, op, path, base64 }) });
  const body = await res.json();
  if (!res.ok) throw new SessionError(body.error ?? `HTTP ${res.status}`);
  return body;
}

const loadTools = () => (tools ??= import("./agent-tools").then((m) => m.createTabTools(fileOp)));

function setAgent(patch: Partial<ReturnType<typeof get>["agent"]>) {
  set({ agent: { ...get().agent, ...patch } });
}

async function run(call: { key: string; request: { id?: unknown; params?: { name?: string } } }) {
  currentKey = call.key;
  setAgent({ tool: call.request.params?.name ?? null });
  let response: unknown;
  try {
    const { handle, sync } = await loadTools();
    sync();
    response = await handle(JSON.stringify(call.request));
  } catch (err) {
    response = { jsonrpc: "2.0", id: call.request.id ?? null, error: { code: -32603, message: (err as Error).message } };
  }
  try {
    await fetch(`${base}/agent/result`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: call.key, response }) });
  } finally {
    currentKey = null;
    setAgent({ tool: null });
  }
}

/** Connect to the agent's MCP server on this machine; remembered, so the tab connects again when reopened. */
export function connectAgent(port = get().agent.port) {
  disconnectAgent(false);
  localStorage.setItem(STORED, String(port));
  base = `http://127.0.0.1:${port}`;
  setAgent({ status: "connecting", port, message: `Looking for the agent's ScadDesigner MCP server at 127.0.0.1:${port}: it runs while the agent's app (Claude Code, Claude Desktop…) has it added.` });
  void loadTools();
  const es = new EventSource(`${base}/agent`);
  source = es;
  es.addEventListener("hello", () => setAgent({ status: "connected", message: null }));
  es.addEventListener("call", (e) => {
    const call = JSON.parse((e as MessageEvent).data);
    queue = queue.then(() => run(call));
  });
  es.addEventListener("replaced", () => {
    disconnectAgent(false);
    setAgent({ message: "Another ScadDesigner tab connected to the agent." });
  });
  // The browser retries on its own; until it gets through, say what it is waiting for.
  es.onerror = () => {
    if (source === es && get().agent.status === "connected") setAgent({ status: "connecting", message: "Lost the agent's server; reconnecting…" });
  };
}

export function disconnectAgent(forget = true) {
  source?.close();
  source = null;
  if (forget) localStorage.removeItem(STORED);
  setAgent({ status: "off", tool: null, message: null });
}

/** On load: connect again if this tab was connected last time. */
export function resumeAgent() {
  const stored = localStorage.getItem(STORED);
  if (stored) connectAgent(Number(stored) || get().agent.port);
}
