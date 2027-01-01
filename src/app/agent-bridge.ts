// The browser end of the bridge to an agent: this tab connects to the MCP server of an agent on this computer (src/node/mcp/bridge.ts, 127.0.0.1) — Claude Desktop, Claude Code, Codex… — and runs its tool calls here (agent-tools.ts, loaded on connecting, so a tab that never connects doesn't download them). The tab talks to that server directly, wherever the app itself is served from, so nothing passes through the site. Paths the agent names (render { path }, open_target, export_model) are read and written by the server, which allows only the path of the call being run.

import { useApp, type AgentState } from "./store";
import { SessionError } from "@/workspace/mcp/host";

const get = useApp.getState;
const set = useApp.setState;
const STORED = "scad-designer.agent";

let source: EventSource | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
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

function setAgent(patch: Partial<AgentState>) {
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

/** Connect to the agent's MCP server on this computer; remembered, so the tab connects again when reopened. */
export function connectAgent(port = get().agent.port, retrying = false) {
  const message = get().agent.message;
  disconnectAgent(false);
  localStorage.setItem(STORED, String(port));
  base = `http://127.0.0.1:${port}`;
  setAgent({ status: "connecting", port, message: retrying ? message : `Looking for the agent's ScadDesigner MCP server at 127.0.0.1:${port}: it runs while the agent's app has it added.` });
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
  es.onerror = () => {
    if (source !== es) return;
    if (get().agent.status === "connected") setAgent({ status: "connecting", message: "Lost the agent's server; reconnecting…" });
    // The browser retries after a network error on its own, but not after a refusal (this page not let in): try again from the start, so fixing the server's settings is enough.
    if (es.readyState === EventSource.CLOSED) {
      const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
      setAgent({ status: "connecting", message: `Can't reach the agent's ScadDesigner MCP server at 127.0.0.1:${port}${local ? "" : `, or it doesn't let this page in (add SCAD_DESIGNER_ORIGINS=${location.origin} to it)`}. Trying again…` });
      retry = setTimeout(() => source === es && connectAgent(port, true), 3000);
    }
  };
}

export function disconnectAgent(forget = true) {
  if (retry) clearTimeout(retry);
  retry = null;
  source?.close();
  source = null;
  if (forget) localStorage.removeItem(STORED);
  setAgent({ status: "off", tool: null, message: null });
}

export function showAgentPanel(open: boolean) {
  setAgent({ panel: open });
}

/** On load: connect again if this tab was connected last time. */
export function resumeAgent() {
  const stored = localStorage.getItem(STORED);
  if (stored) connectAgent(Number(stored) || get().agent.port);
}
