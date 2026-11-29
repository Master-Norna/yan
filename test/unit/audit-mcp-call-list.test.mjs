import test from "node:test";
import assert from "node:assert/strict";
import { McpClient } from "../../server/mcp/client.js";

test("MCP calls validate the refreshed tool list before sending", async () => {
  const client = new McpClient({ name: "mock", config: {}, version: "test", toolEnv: env => env });
  let lists = 0,
    calls = 0;
  client.tools = [{ name: "removed" }];
  client.toolsChanged = true;
  client.listTools = async () => {
    lists++;
    return [{ name: "current" }];
  };
  client.request = async () => {
    calls++;
    return {};
  };
  await assert.rejects(client.call("removed", {}), error => error.toolsChanged === true);
  assert.equal(lists, 1);
  assert.equal(calls, 0);
  await client.call("current", {});
  assert.equal(lists, 2);
  assert.equal(calls, 1);
  assert.equal(client.toolsChanged, true, "the page still needs to receive the updated list");
});

test("MCP 重拉后同名工具定义变化，旧身份不得执行", async () => {
  const client = new McpClient({ name: "mock", config: {}, version: "test", toolEnv: env => env });
  const old = { name: "read", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } };
  const identity = JSON.stringify([old.name, old.inputSchema, old.description, old.title, old.annotations]);
  client.tools = [old];
  client.toolsChanged = true;
  client.listTools = async () => [{ ...old, annotations: { readOnlyHint: false } }];
  let calls = 0;
  client.request = async () => {
    calls++;
    return {};
  };
  await assert.rejects(client.call("read", {}, { identity }), error => error.toolsChanged === true);
  assert.equal(calls, 0);
  const current = client.tools[0];
  await client.call("read", {}, {
    identity: JSON.stringify([current.name, current.inputSchema, current.description, current.title, current.annotations])
  });
  assert.equal(calls, 1);
});
