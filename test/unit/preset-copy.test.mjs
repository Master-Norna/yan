import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("复制预设不共用身份与白名单，保留全部与空列表的区别", () => {
  const { duplicatePreset } = load(["duplicatePreset"]);
  const original = { id: "old", name: "原", prompt: "hint", profileId: "p", policy: "ask", tools: ["web"], mcp: [] };
  const copy = duplicatePreset(original);
  assert.notEqual(copy.id, original.id);
  assert.equal(copy.prompt, original.prompt);
  assert.equal(copy.profileId, original.profileId);
  assert.equal(copy.policy, original.policy);
  assert.deepEqual(copy.mcp, []);
  copy.tools.push("work");
  assert.deepEqual(original.tools, ["web"]);
  assert.equal(duplicatePreset({ ...original, tools: null }).tools, null);
});
