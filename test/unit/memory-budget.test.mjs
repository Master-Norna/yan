// 全局记忆只限注入量，分类正文不截断，未送出的版本不当作已读。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("预算不足时省略整类，已读版本只对应实际送出的正文", () => {
  const f = load(["memoryText", "memoryBudget", "estimateText", "store", "memoryStamp"]);
  const small = { id: "m1", category: "偏好", text: "简短", updatedAt: "2026-01-01" };
  const large = { id: "m2", category: "项目", text: "a".repeat(10000), updatedAt: "2026-01-02" };
  f.store.memory.items = [small, large];
  const seen = new Map([["旧类", "旧版本"]]);
  const budget = f.memoryBudget({ contextWindow: 400 });
  const text = f.memoryText(seen, budget);
  assert.match(text, /简短/);
  assert.match(text, /未带入/);
  assert.doesNotMatch(text, /aaaa/);
  assert.equal(seen.get("偏好"), f.memoryStamp(small));
  assert.equal(seen.has("项目"), false);
  assert.equal(seen.has("旧类"), false);
  assert(f.estimateText(text) <= budget);
  assert.equal(f.store.memory.items[1].text, large.text, "不改变存储内容");
  assert.doesNotMatch(f.memoryText(new Map(), 20000), /未带入/);
});

test("超长未带入的已有类不能因模型未读而被覆盖或整份塞回工具结果", async () => {
  const f = load([
    "TOOLS",
    "store",
    `setup: () => {
      store.settings.memoryEnabled = true;
      store.memory.items = [{ id: "m1", category: "项目", text: "a".repeat(200000), updatedAt: "2026-01-01" }];
    }`
  ]);
  f.setup();
  const updates = new Map();
  const result = await f.TOOLS.get("remember").run(
    {},
    { category: "项目", text: "新正文" },
    { memory: new Map(), memoryUpdates: updates, conversation: { id: "c1" } }
  );
  assert.equal(result.ok, false);
  assert.match(result.content, /超过本答的记忆预算/);
  assert(result.content.length < 1000);
  assert.equal(updates.size, 0);
  assert.equal(f.store.memory.items[0].text.length, 200000);
});
