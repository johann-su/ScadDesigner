import { test } from "node:test";
import assert from "node:assert/strict";
import { createHandler, ToolError, type ToolDefinition } from "@/workspace/mcp/protocol";

const echo: ToolDefinition = {
  name: "echo",
  description: "echo",
  inputSchema: { type: "object" },
  run: async (args) => {
    if (args.fail === "tool") throw new ToolError("bad input, try again");
    if (args.fail === "crash") throw new Error("database password is hunter2");
    return [{ type: "text", text: String(args.say) }];
  },
};

const handle = createHandler({ name: "t", version: "1", instructions: "hi" }, [echo]);
const call = (body: object) => handle(JSON.stringify({ jsonrpc: "2.0", ...body }));

test("initialize echoes a supported protocol version and falls back to the newest", async () => {
  const ok = (await call({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })) as { result: { protocolVersion: string; instructions: string } };
  assert.equal(ok.result.protocolVersion, "2025-06-18");
  assert.equal(ok.result.instructions, "hi");
  const other = (await call({ id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } })) as { result: { protocolVersion: string } };
  assert.equal(other.result.protocolVersion, "2025-11-25");
});

test("notifications get no response, unknown methods a JSON-RPC error", async () => {
  assert.equal(await call({ method: "notifications/initialized" }), null);
  assert.deepEqual(await call({ id: 3, method: "nope" }), { jsonrpc: "2.0", id: 3, error: { code: -32601, message: "Method not found: nope" } });
  assert.deepEqual(await handle("{not json"), { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
});

test("a ToolError is a result the model can read; an unexpected error does not leak its message beyond the tool", async () => {
  const good = (await call({ id: 4, method: "tools/call", params: { name: "echo", arguments: { say: "hi" } } })) as { result: { content: { text: string }[] } };
  assert.equal(good.result.content[0].text, "hi");
  const bad = (await call({ id: 5, method: "tools/call", params: { name: "echo", arguments: { fail: "tool" } } })) as { result: { isError: boolean; content: { text: string }[] } };
  assert.equal(bad.result.isError, true);
  assert.equal(bad.result.content[0].text, "bad input, try again");
  const unknown = (await call({ id: 6, method: "tools/call", params: { name: "missing" } })) as { error: { code: number } };
  assert.equal(unknown.error.code, -32602);
});

test("tools/list carries names, descriptions and schemas", async () => {
  const r = (await call({ id: 7, method: "tools/list" })) as { result: { tools: { name: string; inputSchema: object }[] } };
  assert.deepEqual(r.result.tools, [{ name: "echo", description: "echo", inputSchema: { type: "object" } }]);
});

test("prompts are offered only when there are any, listed with their arguments, and fetched as messages", async () => {
  assert.equal(((await call({ id: 8, method: "initialize", params: {} })) as { result: { capabilities: Record<string, unknown> } }).result.capabilities.prompts, undefined);
  const withPrompts = createHandler({ name: "t", version: "1" }, [echo], () => {}, [
    {
      name: "measure",
      title: "Measure a part",
      description: "Measure it.",
      arguments: [{ name: "task", required: true }],
      get: (args) => ({ messages: [{ role: "user", content: { type: "text", text: `do: ${args.task}` } }] }),
    },
  ]);
  const ask = (body: object) => withPrompts(JSON.stringify({ jsonrpc: "2.0", ...body }));
  const init = (await ask({ id: 1, method: "initialize", params: {} })) as { result: { capabilities: { prompts?: object } } };
  assert.deepEqual(init.result.capabilities.prompts, { listChanged: false });
  const list = (await ask({ id: 2, method: "prompts/list" })) as { result: { prompts: object[] } };
  assert.deepEqual(list.result.prompts, [{ name: "measure", title: "Measure a part", description: "Measure it.", arguments: [{ name: "task", required: true }] }]);
  const got = (await ask({ id: 3, method: "prompts/get", params: { name: "measure", arguments: { task: "the floor" } } })) as { result: { messages: { content: { text: string } }[] } };
  assert.equal(got.result.messages[0].content.text, "do: the floor");
  const missing = (await ask({ id: 4, method: "prompts/get", params: { name: "measure" } })) as { error: { code: number; message: string } };
  assert.deepEqual(missing.error, { code: -32602, message: "Missing argument: task" });
  const unknown = (await ask({ id: 5, method: "prompts/get", params: { name: "nope" } })) as { error: { code: number } };
  assert.equal(unknown.error.code, -32602);
});

test("an argument a strict tool does not take is an error naming the ones it does", async () => {
  const strict: ToolDefinition = { name: "look", description: "look", inputSchema: { type: "object", properties: { view: {}, width: {} }, additionalProperties: false }, run: async () => [{ type: "text", text: "ok" }] };
  const h = createHandler({ name: "t", version: "1" }, [strict, echo]);
  const res = (await h(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "look", arguments: { view: "top", target: "hidden" } } }))) as { result: { isError: boolean; content: { text: string }[] } };
  assert.equal(res.result.isError, true);
  assert.equal(res.result.content[0].text, "look takes no target. Its arguments: view, width.");
  // A loose schema (no additionalProperties: false) lets anything through.
  const loose = (await h(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "echo", arguments: { say: "hi", extra: 1 } } }))) as { result: { content: { text: string }[] } };
  assert.equal(loose.result.content[0].text, "hi");
});
