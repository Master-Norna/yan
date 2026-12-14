// 显式筛选但没有匹配时，运行器不能静默落成「0 过 0 败、退出码 0」：名字打错多半是拼错，
// 要报出来；bridge-security、sandbox-replay 这类另有跑法的脚本匹配到文件即算选中，交回运行器处理。
import test from "node:test";
import assert from "node:assert/strict";
import { selectSpecFiles } from "../helpers/spec-select.mjs";

const files = ["memory.mjs", "side-notes.mjs", "bridge-security.mjs", "sandbox-replay.mjs"];

test("无筛选时全部留下，不报未匹配", () => {
  const { matched, unknown } = selectSpecFiles(files, []);
  assert.deepEqual(matched, files);
  assert.deepEqual(unknown, []);
});

test("命中一条：照常挑出", () => {
  const { matched, unknown } = selectSpecFiles(files, ["memory"]);
  assert.deepEqual(matched, ["memory.mjs"]);
  assert.deepEqual(unknown, []);
});

test("名字打错：一个文件都没匹配，报出未匹配的名字", () => {
  const { matched, unknown } = selectSpecFiles(files, ["no-such-spec"]);
  assert.deepEqual(matched, []);
  assert.deepEqual(unknown, ["no-such-spec"]);
});

test("多个名字里有一个打错：照样报出来", () => {
  const { unknown } = selectSpecFiles(files, ["memory", "no-such-spec"]);
  assert.deepEqual(unknown, ["no-such-spec"]);
});

test("bridge-security 与 sandbox-replay 匹配到文件即算选中，不算未匹配", () => {
  assert.deepEqual(selectSpecFiles(files, ["bridge-security"]), { matched: ["bridge-security.mjs"], unknown: [] });
  assert.deepEqual(selectSpecFiles(files, ["sandbox-replay"]).unknown, []);
});

test("分片只由环境变量给，不在这里报错", () => {
  assert.deepEqual(selectSpecFiles(files, []).unknown, []);
});
