import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("预设 ID 去重，坏的白名单不扩大为全给", () => {
  const { normalizePresets } = load(["normalizePresets"]);
  const presets = normalizePresets([
    { id: "a", tools: {}, mcp: "all" },
    { id: "a", tools: null },
    { id: "b", tools: ["web", "web", 1], mcp: [] },
    { id: "c" }
  ]);
  assert.equal(presets.length, 3);
  assert.deepEqual(presets[0].tools, []);
  assert.deepEqual(presets[0].mcp, []);
  assert.deepEqual(presets[1].tools, ["web"]);
  assert.deepEqual(presets[1].mcp, []);
  assert.equal(presets[2].tools, null);
});

test("MCP 改名随预设迁移，删除不让同名新服务承接旧白名单", () => {
  const { store, syncPresetMcpReferences } = load(["store", "syncPresetMcpReferences"]);
  store.settings.presets = [{ mcp: ["old", "builtin"] }, { mcp: null }, { mcp: [] }];
  syncPresetMcpReferences({ old: {} }, { next: {} }, "old", "next");
  assert.deepEqual(store.settings.presets[0].mcp, ["next", "builtin"]);
  syncPresetMcpReferences({ next: {} }, {});
  assert.deepEqual(store.settings.presets[0].mcp, ["builtin"]);
  syncPresetMcpReferences({}, { next: {} });
  const references = store.settings.presets.map(preset => preset.mcp);
  assert.deepEqual(references, [["builtin"], null, []]);
});
