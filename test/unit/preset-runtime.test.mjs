import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("本答交过的工具仍须符合当前预设；放宽也不会补发本答未给的工具", () => {
  const { store, toolAccessDenied } = load(["store", "toolAccessDenied"]);
  const preset = { id: "p", tools: null };
  store.settings.presets = [preset];
  const ctx = { conversation: { presetId: "p" }, offered: new Set(["write_file"]) };
  const step = { name: "write_file" };
  assert.equal(toolAccessDenied(step, ctx), null);
  preset.tools = [];
  assert.equal(toolAccessDenied(step, ctx).ok, false);
  preset.tools = null;
  ctx.offered.clear();
  assert.equal(toolAccessDenied(step, ctx).ok, false);
});

test("未选的 MCP 服务不透露目标参数或工具目录", async () => {
  const f = load(["store", "mcp", "MCP_LAZY_TOOLS", "PROMPTS"]);
  f.PROMPTS.mcp = { unknown: "{{known}}" };
  f.store.settings.presets = [{ id: "p", mcp: ["allowed"] }];
  f.mcp.lazy = ["allowed", "secret"];
  f.mcp.servers = {
    allowed: { ok: true, tools: [{ name: "visible" }] },
    secret: { ok: true, tools: [{ name: "hidden", inputSchema: { type: "object" } }] }
  };
  const ctx = { conversation: { presetId: "p" } };
  const call = f.MCP_LAZY_TOOLS.find(tool => tool.name === "mcp_call");
  const result = await call.run({}, { server: "secret", tool: "hidden", params: {} }, ctx);
  assert.equal(result.ok, false);
  assert.match(result.content, /allowed/);
  assert.doesNotMatch(result.content, /hidden|secret|inputSchema/);
  const describe = f.MCP_LAZY_TOOLS.find(tool => tool.name === "mcp_describe");
  const described = await describe.run({}, { server: "secret", tools: ["hidden"] }, ctx);
  assert.equal(described.ok, false);
  assert.match(described.content, /allowed/);
  assert.doesNotMatch(described.content, /hidden|secret|参数：/);
});
