// Connecting an agent, in the top bar: a button (or, once connected, a chip saying what the agent is doing) that opens a short panel — what connecting does, what the agent's server needs, connect and disconnect.

import { useEffect, useRef } from "react";
import { useApp } from "../store";
import { connectAgent, disconnectAgent, showAgentPanel } from "../agent-bridge";

function AgentPanel() {
  const agent = useApp((s) => s.agent);
  const ref = useRef<HTMLDivElement>(null);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

  useEffect(() => {
    const away = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node) && !(e.target as Element).closest?.(".agent-toggle")) showAgentPanel(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && showAgentPanel(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, []);

  return (
    <div className="agent-panel" ref={ref} role="dialog" aria-label="Connect an agent">
      <h2>Connect an agent</h2>
      <p>For an agent in an app on this computer — Claude Desktop, Claude Code, Codex… — with ScadDesigner's MCP server added. Its tools then run in this tab, on what you see: its renders show here, its edits land in the editor, and it sees your target and notes. This tab talks to the agent's server directly at 127.0.0.1:{agent.port}; nothing goes through {local ? "another server" : location.host}.</p>
      {!local && (
        <>
          <p className="agent-fine">
            The server lets in pages from this computer only. Give it this page's address where you add it to the agent's app on this computer — not on the server that hosts ScadDesigner — for example in Claude Code:
          </p>
          <pre className="agent-command">{`claude mcp add --scope user scad-designer -e SCAD_DESIGNER_ORIGINS=${location.origin} -- node /path/to/ScadDesigner/bin/scad-designer-mcp.mjs`}</pre>
          <p className="agent-fine">It runs while the app does (in Claude Code, while a session is open); this tab finds it within a few seconds.</p>
        </>
      )}
      {agent.message && <p className="agent-state">{agent.message}</p>}
      {agent.status === "connected" && <p className="agent-state">Connected: the agent can work in this tab. Keep it open while it works.</p>}
      {agent.status === "off" ? (
        <button className="button is-primary" onClick={() => connectAgent()}>
          Connect
        </button>
      ) : (
        <button className="button" onClick={() => disconnectAgent()}>
          Disconnect
        </button>
      )}
    </div>
  );
}

export function AgentControl() {
  const agent = useApp((s) => s.agent);
  const label = agent.status === "off" ? "Connect agent" : agent.status === "connecting" ? "Agent: connecting…" : agent.tool ? `Agent: ${agent.tool.replace(/_/g, " ")}…` : "Agent connected";
  return (
    <div className="agent-control">
      <button
        className={agent.status === "off" ? "button is-quiet agent-toggle" : `agent-chip agent-toggle is-${agent.status}${agent.tool ? " is-working" : ""}`}
        onClick={() => showAgentPanel(!agent.panel)}
        aria-expanded={agent.panel}
        aria-live="polite"
      >
        {agent.status !== "off" && <span className="agent-dot" aria-hidden />}
        {label}
      </button>
      {agent.panel && <AgentPanel />}
    </div>
  );
}
