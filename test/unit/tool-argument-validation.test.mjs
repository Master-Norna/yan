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

test("外部工具别名归位后删掉原键：MCP 服务不再收到重复字段", () => {
  const f = load(["normalizeArguments"]);
  const schema = { properties: { path: { type: "string" }, limit: { type: "integer" } } };
  const out = f.normalizeArguments(schema, { file_path: "C:/x", limit: 5 }, true);
  assert.deepEqual(out.problems, []);
  assert.deepEqual(out.args, { path: "C:/x", limit: 5 });
  assert.equal("file_path" in out.args, false);
  // 正名已在参数里：别名不归位，原键也不动
  const both = f.normalizeArguments(schema, { path: "C:/y", file_path: "C:/x" }, true);
  assert.equal(both.args.path, "C:/y");
  assert.equal(both.args.file_path, "C:/x");
  // 别名本身就在 schema 属性里：不归位，也不删
  const aliasSchema = { properties: { path: { type: "string" }, file_path: { type: "string" } } };
  const kept = f.normalizeArguments(aliasSchema, { file_path: "C:/x" }, true);
  assert.equal(kept.args.file_path, "C:/x");
  assert.equal(kept.args.path, undefined);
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

test("布尔参数始终认中文「是」「否」，不受界面语言影响", t => {
  globalThis.YAN_EN = { 是: "Yes", 否: "No" };
  t.after(() => delete globalThis.YAN_EN);
  const f = load(["normalizeArguments"]);
  const schema = { properties: { a: { type: "boolean" }, b: { type: "boolean" } } };
  const out = f.normalizeArguments(schema, { a: "是", b: "否" }, true);
  assert.deepEqual(out.problems, []);
  assert.deepEqual(out.args, { a: true, b: false });
});

test("必填数组摊平字段装回一项后清理非 schema 顶层键，保留 schema 自身顶层键", () => {
  const f = load(["normalizeArguments"]);
  const schema = {
    required: ["items"],
    properties: {
      title: { type: "string" },
      items: { type: "array", items: { type: "object", properties: { title: { type: "string" }, note: { type: "string" } } } }
    }
  };
  const out = f.normalizeArguments(schema, { title: "保留顶层", note: "应从顶层删掉" }, true);
  assert.deepEqual(out.problems, []);
  assert.deepEqual(out.args, { title: "保留顶层", items: [{ title: "保留顶层", note: "应从顶层删掉" }] });
  assert.equal("note" in out.args, false);
});
