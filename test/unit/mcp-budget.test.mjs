// 自动模式共用逐件工具预算，显式选择不受自动预算影响。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("多个小服务合计超过预算时按需给，显式逐件给不受影响", () => {
  const f = load([
    "mcp",
    "TOOLS",
    `setup: () => {
      store.settings.mcpServers = { first: { command: "node" }, second: { command: "node" }, forced: { command: "node", load: "inline" } };
      for (const name of ["first", "second", "forced"])
        mcp.servers[name] = { ok: true, tools: [{ name: "read", description: "a".repeat(7000), inputSchema: { type: "object" } }] };
      stageSync = () => {};
      registerMcpTools();
    }`
  ]);
  f.setup();
  assert.deepEqual(f.mcp.lazy, ["second"]);
  assert.equal(f.TOOLS.has("mcp__first__read"), true);
  assert.equal(f.TOOLS.has("mcp__forced__read"), true);
  assert.equal(f.TOOLS.has("mcp_call"), true);
});
