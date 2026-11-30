import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("MCP 大服务默认逐件登记，只有显式按需才使用目录", () => {
  const f = load([
    "TOOLS",
    "mcp",
    "registerMcpTools",
    "setup: config => { store.settings.mcpServers = { demo: config }; stageSync = () => {}; }"
  ]);
  const tools = Array.from({ length: 42 }, (_, i) => ({
    name: "tool_" + i,
    description: "说明".repeat(300),
    inputSchema: { type: "object", properties: {} }
  }));
  assert(JSON.stringify(tools).length > 12000);
  f.mcp.servers = { demo: { ok: true, tools } };
  for (const config of [{}, { load: "auto" }, { load: "inline" }, { load: "lazy" }]) {
    f.setup(config);
    f.registerMcpTools();
    const lazy = config.load === "lazy";
    assert.equal([...f.TOOLS.values()].filter(tool => tool.server === "demo").length, lazy ? 0 : tools.length);
    assert.equal(f.TOOLS.has("mcp_describe"), lazy);
    assert.equal(f.TOOLS.has("mcp_call"), lazy);
  }
});
