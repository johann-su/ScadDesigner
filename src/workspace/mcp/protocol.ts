// A minimal MCP server over stdio: newline-delimited JSON-RPC 2.0 with initialize, tools/list, tools/call, prompts/list, prompts/get and ping. Hand-written rather than pulling in the SDK (which brings an HTTP stack this server never uses), and kept free of I/O so the whole wire contract is unit-tested.

export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

export interface ToolContent {
  type: "text" | "image";
  text?: string;
  data?: string;
  mimeType?: string;
}

export interface ToolDefinition {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  run(args: Record<string, unknown>): Promise<ToolContent[]>;
}

/** A prompt the person can pick in their client (a workflow: "recreate a mesh"); its messages start the conversation. */
export interface PromptDefinition {
  name: string;
  title?: string;
  description: string;
  arguments?: { name: string; description?: string; required?: boolean }[];
  get(args: Record<string, string>): { description?: string; messages: { role: "user" | "assistant"; content: { type: "text"; text: string } }[] };
}

/** A failure the model should read and act on — returned as a tool result with isError, not as a protocol error. */
export class ToolError extends Error {}

interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface ServerInfo {
  name: string;
  version: string;
  instructions?: string;
}

export function createHandler(info: ServerInfo, tools: ToolDefinition[], onUnexpected: (err: unknown) => void = () => {}, prompts: PromptDefinition[] = []) {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const promptsByName = new Map(prompts.map((p) => [p.name, p]));
  return async function handle(raw: string): Promise<object | null> {
    let msg: Request;
    try {
      msg = JSON.parse(raw);
    } catch {
      return { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } };
    }
    if (typeof msg !== "object" || msg === null || typeof msg.method !== "string") {
      return { jsonrpc: "2.0", id: (msg as Request)?.id ?? null, error: { code: -32600, message: "Invalid request" } };
    }
    const isNotification = msg.id === undefined;
    const reply = (result: object) => (isNotification ? null : { jsonrpc: "2.0", id: msg.id, result });
    const fail = (code: number, message: string) => (isNotification ? null : { jsonrpc: "2.0", id: msg.id, error: { code, message } });

    switch (msg.method) {
      case "initialize": {
        const asked = String(msg.params?.protocolVersion ?? "");
        return reply({
          protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(asked) ? asked : SUPPORTED_PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false }, ...(prompts.length ? { prompts: { listChanged: false } } : {}) },
          serverInfo: { name: info.name, version: info.version },
          ...(info.instructions ? { instructions: info.instructions } : {}),
        });
      }
      case "ping":
        return reply({});
      case "tools/list":
        return reply({
          tools: tools.map((t) => ({
            name: t.name,
            ...(t.title ? { title: t.title } : {}),
            description: t.description,
            inputSchema: t.inputSchema,
            ...(t.annotations ? { annotations: t.annotations } : {}),
          })),
        });
      case "tools/call": {
        const name = String(msg.params?.name ?? "");
        const tool = byName.get(name);
        if (!tool) return fail(-32602, `Unknown tool: ${name}`);
        const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
        if (typeof args !== "object" || args === null || Array.isArray(args)) return fail(-32602, "arguments must be an object");
        // A misspelt or invented argument would otherwise be ignored without a word: tell the model what the tool takes.
        const schema = tool.inputSchema as { properties?: Record<string, unknown>; additionalProperties?: boolean };
        const unknown = schema.additionalProperties === false ? Object.keys(args).filter((k) => !(k in (schema.properties ?? {}))) : [];
        if (unknown.length) {
          const takes = Object.keys(schema.properties ?? {});
          return reply({ content: [{ type: "text", text: `${name} takes no ${unknown.join(", ")}. Its arguments: ${takes.length ? takes.join(", ") : "none"}.` }], isError: true });
        }
        try {
          return reply({ content: await tool.run(args) });
        } catch (err) {
          if (err instanceof ToolError) return reply({ content: [{ type: "text", text: err.message }], isError: true });
          onUnexpected(err);
          return reply({ content: [{ type: "text", text: `Internal error: ${(err as Error)?.message ?? String(err)}` }], isError: true });
        }
      }
      case "prompts/list":
        return reply({
          prompts: prompts.map((p) => ({ name: p.name, ...(p.title ? { title: p.title } : {}), description: p.description, ...(p.arguments ? { arguments: p.arguments } : {}) })),
        });
      case "prompts/get": {
        const name = String(msg.params?.name ?? "");
        const prompt = promptsByName.get(name);
        if (!prompt) return fail(-32602, `Unknown prompt: ${name}`);
        const raw = msg.params?.arguments ?? {};
        if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return fail(-32602, "arguments must be an object");
        const args = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, String(v)]));
        const missing = (prompt.arguments ?? []).filter((a) => a.required && !args[a.name]).map((a) => a.name);
        if (missing.length) return fail(-32602, `Missing argument: ${missing.join(", ")}`);
        return reply(prompt.get(args));
      }
      default:
        if (msg.method.startsWith("notifications/")) return null;
        return fail(-32601, `Method not found: ${msg.method}`);
    }
  };
}
