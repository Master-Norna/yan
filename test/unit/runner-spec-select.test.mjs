// 显式筛选但没有可跑的用例时，运行器不能静默落成「0 过 0 败、退出码 0」：
// 名字打错要报出来；骨架、假服务不是用例；sandbox-replay 另行手跑；bridge-security 有单独入口。
import test from "node:test";
import assert from "node:assert/strict";
import { selectSpecFiles, shardSpecFiles } from "../helpers/spec-select.mjs";

const files = [
  "memory.mjs",
  "side-notes.mjs",
  "bridge-security.mjs",
  "sandbox-replay.mjs",
  "run.mjs",
  "lib.mjs",
  "fake-llm.mjs",
  "fake-mcp.mjs",
  "prompt-size.mjs"
];

test("无筛选时全部留下，不报未匹配", () => {
  const { matched, unknown } = selectSpecFiles(files, []);
  assert.deepEqual(matched, files);
  assert.deepEqual(unknown, []);
});

test("命中一条：照常挑出", () => {
  const { matched, runnable, unknown } = selectSpecFiles(files, ["memory"]);
  assert.deepEqual(matched, ["memory.mjs"]);
  assert.deepEqual(runnable, ["memory.mjs"]);
  assert.deepEqual(unknown, []);
});

test("名字打错：一个文件都没匹配，报出未匹配的名字", () => {
  const { matched, runnable, unknown } = selectSpecFiles(files, ["no-such-spec"]);
  assert.deepEqual(matched, []);
  assert.deepEqual(runnable, []);
  assert.deepEqual(unknown, ["no-such-spec"]);
});

test("多个名字里有一个打错：照样报出来", () => {
  const { unknown } = selectSpecFiles(files, ["memory", "no-such-spec"]);
  assert.deepEqual(unknown, ["no-such-spec"]);
});

test("骨架与假服务匹配到文件，但不算可运行的用例", () => {
  for (const name of ["run.mjs", "lib.mjs", "fake-llm.mjs", "fake-mcp.mjs"]) {
    const { matched, runnable, unknown } = selectSpecFiles(files, [name]);
    assert.deepEqual(matched, [name], name);
    assert.deepEqual(runnable, [], name);
    assert.deepEqual(unknown, [], name);
  }
});

test("sandbox-replay 单独列为手跑，不算套件用例", () => {
  const { matched, runnable, manual, unknown } = selectSpecFiles(files, ["sandbox-replay"]);
  assert.deepEqual(matched, ["sandbox-replay.mjs"]);
  assert.deepEqual(runnable, []);
  assert.deepEqual(manual, ["sandbox-replay.mjs"]);
  assert.deepEqual(unknown, []);
});

test("bridge-security 仍由运行器单独入口处理", () => {
  const { matched, runnable } = selectSpecFiles(files, ["bridge-security"]);
  assert.deepEqual(matched, ["bridge-security.mjs"]);
  assert.deepEqual(runnable, []);
});

test("prompt-size 是可运行用例：随套件跑，只报数字", () => {
  assert.deepEqual(selectSpecFiles(files, ["prompt-size"]).runnable, ["prompt-size.mjs"]);
});

test("分片只由环境变量给，不在这里报错", () => {
  assert.deepEqual(selectSpecFiles(files, []).unknown, []);
});

test("分片按排序后的位置轮流分配：1/1 全给，1/2 与 2/2 合起来不重不漏", () => {
  const runnable = selectSpecFiles(files, []).runnable;
  assert.deepEqual(shardSpecFiles(runnable, 1, 1), runnable.slice().sort());
  const first = shardSpecFiles(runnable, 1, 2),
    second = shardSpecFiles(runnable, 2, 2);
  assert.deepEqual([...first, ...second].sort(), runnable.slice().sort());
  assert.equal(first.filter(file => second.includes(file)).length, 0);
});

test("点名的用例落在别的分片：这一片筛成空，运行器据此报错", () => {
  const runnable = selectSpecFiles(files, ["memory"]).runnable;
  assert.deepEqual(shardSpecFiles(runnable, 1, 2), []);
  assert.deepEqual(shardSpecFiles(runnable, 2, 2), ["memory.mjs"]);
});

test("点名的一批里只有一部分在本片：只跑本片的", () => {
  const runnable = selectSpecFiles(files, ["memory", "side-notes"]).runnable;
  assert.deepEqual(shardSpecFiles(runnable, 1, 2), ["side-notes.mjs"]);
});
