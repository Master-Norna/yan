// 报告 10：在 A 新建、桥接还没回话就切到 B。回来时根已换，不能再把 A 的名字拼到 B 上、
// 也不能拿旧根去打开新页签；清理也只清本次那一次新建。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("新建跨过换根：根代次、根或那一次新建变了都不再接着做", () => {
  const f = load(["work", "workCreationStillCurrent"]);
  const creating = { kind: "file", dir: "/A" };
  Object.assign(f.work, { creating, root: "/A", rootRev: 7 });
  assert.equal(f.workCreationStillCurrent(creating, "/A", 7), true);

  // 换到 B：代次变了
  f.work.root = "/B";
  f.work.rootRev = 8;
  assert.equal(f.workCreationStillCurrent(creating, "/A", 7), false);

  // 换过根又换回 A：代次不同，仍不算同一次
  f.work.root = "/A";
  assert.equal(f.workCreationStillCurrent(creating, "/A", 7), false);

  f.work.rootRev = 7;
  assert.equal(f.workCreationStillCurrent(creating, "/A", 7), true);

  // 另一次新建顶了这一笔：只清本次的那一条
  f.work.creating = { kind: "dir", dir: "/A" };
  assert.equal(f.workCreationStillCurrent(creating, "/A", 7), false);
});
