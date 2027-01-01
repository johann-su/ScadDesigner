// The connection to an agent in the top bar: connect this tab to the agent's MCP server on this machine, see what it is doing, disconnect.

import { useApp } from "../store";
import { connectAgent, disconnectAgent } from "../agent-bridge";

export function AgentControl() {
  const agent = useApp((s) => s.agent);
  if (agent.status === "off") {
    return (
      <button className="button is-quiet" onClick={() => connectAgent()} title={agent.message ?? `Let an agent (Claude Code, Claude Desktop…) with the ScadDesigner MCP server work in this tab. It connects to 127.0.0.1:${agent.port} on this computer; nothing leaves it.`}>
        Connect agent
      </button>
    );
  }
  const label = agent.status === "connecting" ? "Agent: connecting…" : agent.tool ? `Agent: ${agent.tool.replace(/_/g, " ")}…` : "Agent connected";
  return (
    <button className={`agent-chip is-${agent.status}${agent.tool ? " is-working" : ""}`} onClick={() => disconnectAgent()} title={`${agent.message ?? (agent.status === "connected" ? "The agent's tools run in this tab: its renders show here and its edits land in the editor." : "")} Click to disconnect.`.trim()} aria-live="polite">
      <span className="agent-dot" aria-hidden />
      {label}
    </button>
  );
}
