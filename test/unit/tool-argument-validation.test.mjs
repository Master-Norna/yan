import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("理顺后仍不合的顶层类型不给工具或缓存", () => {
  const f = load(["normalizeArguments"]);
  const schema = {
    properties: { page: { type: "integer" }, params: { type: "object" }, enabled: { type: "boolean" } }
  };
  const bad = f.normalizeArguments(schema, { page: 1.5, params: "not json", enabled: "maybe" });
  assert.equal(bad.problems.length, 3);
  const good = f.normalizeArguments(schema, { page: "2", params: '{"x":1}', enabled: "true" });
  assert.deepEqual(good.problems, []);
  assert.deepEqual(good.args, { page: 2, params: { x: 1 }, enabled: true });
});

test("外部工具的枚举、数值约束经规范化后检查，内置工具保留自己的容错约定", () => {
  const f = load(["normalizeArguments"]);
  const schema = { properties: { mode: { type: "string", enum: ["a", "b"] }, n: { type: "number", minimum: 0, maximum: 5 } } };
  assert.equal(f.normalizeArguments(schema, { mode: "c", n: "6" }, true).problems.length, 2);
  assert.deepEqual(f.normalizeArguments(schema, { mode: "a", n: "5" }, true).problems, []);
  assert.deepEqual(f.normalizeArguments(schema, { mode: "c", n: "6" }).problems, []);
});

test("请示旧式对象选项和计划字符串项仍可由各自工具处理", () => {
  const f = load(["normalizeToolArguments"]);
  assert.deepEqual(f.normalizeToolArguments("ask_user", { questions: [{ question: "选一个", options: [{ label: "A" }] }] }).problems, []);
  assert.deepEqual(f.normalizeToolArguments("update_plan", { items: ["做完"] }).problems, []);
});
