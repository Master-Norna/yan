// 报告 12：手工撮要期间续写，最后一答原地又写了一截；旧摘要回来时只核「对象还在、后面没新分隔」，
// 照样插过去，把新写的正文挡在分隔之后。撮要回来要照开工时那几条的样子对一对。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const f = load(["messagePrint", "compactSourceChanged"]);
const messages = () => [
  { id: "u1", role: "user", content: "写一篇" },
  { id: "a1", role: "assistant", content: "写到一半", status: "stopped" }
];

test("被撮的几条没动过：摘要照收", () => {
  const source = messages(),
    printed = source.map(f.messagePrint);
  assert.equal(f.compactSourceChanged(printed, source), false);
});

test("最后一答续写了：这份摘要盖不住新写的，弃掉", () => {
  const source = messages(),
    printed = source.map(f.messagePrint);
  source[1].content += "\n\npartialLATER";
  assert.equal(f.compactSourceChanged(printed, source), true);
});

test("重答、改问、状态变了也算动过；期间新添的一问不在被撮之列", () => {
  const source = messages(),
    printed = source.map(f.messagePrint);
  source[0].content = "换个问法";
  assert.equal(f.compactSourceChanged(printed, source), true);

  const again = messages(),
    print2 = again.map(f.messagePrint);
  again[1].status = "streaming";
  assert.equal(f.compactSourceChanged(print2, again), true);

  const third = messages(),
    print3 = third.map(f.messagePrint);
  third.push({ id: "u2", role: "user", content: "接着问" });
  assert.equal(f.compactSourceChanged(print3, third.slice(0, 2)), false);
});

test("分隔插在最后被撮的那一条之后、新添的一问之前；被续写过就整份弃掉", () => {
  const g = load(["applyCompaction", "messagePrint"]);
  const source = messages(),
    next = { id: "u2", role: "user", content: "接着问" },
    c = { messages: [...source, next] },
    printed = source.map(g.messagePrint);
  g.applyCompaction(c, source.at(-1), source, printed, "摘要正文");
  assert.deepEqual(
    c.messages.map(m => m.role),
    ["user", "assistant", "context", "user"]
  );
  assert.equal(c.messages[2].summary, "摘要正文");

  // 续写了最后一答：这份摘要盖不住新写的正文，弃掉，分隔不插
  const resumed = messages(),
    c2 = { messages: [...resumed, { ...next }] },
    print2 = resumed.map(g.messagePrint);
  resumed[1].content += "\n\npartialLATER";
  assert.throws(() => g.applyCompaction(c2, resumed.at(-1), resumed, print2, "旧摘要"), /又写了新内容/);
  assert.equal(
    c2.messages.some(m => m.role === "context"),
    false
  );
});
