// 报告 15：标成立那一笔记下的测试就是「不过」时，了结判定只看空读数（这一答没现取指纹），
// 把这一项当成了结——下一答连指纹都不再取，测试永远不重测。失败基准不得让整件活退出采集。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const f = load(["intentClosed", "intentEstablished", "intentSealedAnchors", "intentStaleWhy"]);
const KEY = "test:npm run check";
const sealed = print => ({
  id: "root",
  claim: "这一件立住",
  state: "done",
  rev: 1,
  needs: [],
  anchors: [KEY],
  seal: { rev: 1, premises: {}, prints: { [KEY]: print } }
});
const graph = print => ({ nodes: { root: sealed(print) } });

test("标成立当刻测试就不过：不算了结，下一答仍取它的指纹重测", () => {
  const intent = graph("不过");
  assert.equal(f.intentEstablished(intent, "root"), false);
  assert.equal(f.intentClosed(intent).has("root"), false);
  assert.deepEqual(f.intentSealedAnchors(intent), [KEY]);
  assert.match(f.intentStaleWhy(intent, "root"), /不过/);
});

test("已成功了结的旧事仍不翻回：封印记的是过，没现取也算了结", () => {
  const intent = graph("过");
  assert.equal(f.intentEstablished(intent, "root"), true);
  assert.equal(f.intentClosed(intent).has("root"), true);
  assert.deepEqual(f.intentSealedAnchors(intent, f.intentClosed(intent)), []);
  assert.equal(f.intentStaleWhy(intent, "root"), "");
});
