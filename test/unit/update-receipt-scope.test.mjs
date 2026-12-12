// 报告 20：下载途中换过存储根，旧根那一趟的回执回来还写共享的 downloaded —— 先写进去、再发现根变了、
// 再置空，正好把中途在新根里下好的那一份抹掉。回执要先拿在手里，确认这一趟还算数才写进状态。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const f = load(["beginReleaseOp", "releaseOpCurrent"]);

test("同一根、没有更新的操作：这一趟的回执作数", () => {
  const op = f.beginReleaseOp();
  assert.equal(f.releaseOpCurrent(op, { store: op.scope, seq: op.seq }), true);
});

test("换过存储根：旧根那一趟的回执不作数", () => {
  const op = f.beginReleaseOp();
  assert.equal(f.releaseOpCurrent(op, { store: "另一处", seq: op.seq }), false);
});

test("后发的一趟压在上面：先发的那一趟回来时不许再改状态", () => {
  const first = f.beginReleaseOp(),
    second = f.beginReleaseOp();
  assert.equal(f.releaseOpCurrent(first, { store: first.scope, seq: second.seq }), false);
  assert.equal(f.releaseOpCurrent(second, { store: second.scope, seq: second.seq }), true);
});
