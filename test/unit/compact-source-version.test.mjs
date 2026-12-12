// 报告 12：手工撮要期间续写，最后一答原地又写了一截；旧摘要回来时只核「对象还在、后面没新分隔」，
// 照样插过去，把新写的正文挡在分隔之后。更要紧的是重答、改问会整个换掉消息对象——认着开工时的引用，
// 换掉的正文看不见，摘要照样被采纳。回来时按 id 取此刻的那几条，重新攒一遍转写逐字比。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const f = load(["applyCompaction", "compactTranscript"]);
const messages = () => [
  { id: "u1", role: "user", content: "写一篇" },
  { id: "a1", role: "assistant", content: "写到一半", status: "stopped" }
];

test("被撮的几条没动过：摘要照收，分隔插在最后被撮的那一条之后", async () => {
  const source = messages(),
    next = { id: "u2", role: "user", content: "接着问" },
    c = { messages: [...source, { ...next }] },
    asked = (await f.compactTranscript(source)).join("\n\n");
  await f.applyCompaction(c, source, asked, "摘要正文");
  assert.deepEqual(
    c.messages.map(m => m.id),
    ["u1", "a1", "u2"].slice(0, 2).concat(c.messages.slice(2).map(m => m.id))
  );
  assert.deepEqual(
    c.messages.map(m => m.role),
    ["user", "assistant", "context", "user"]
  );
  assert.equal(c.messages[2].summary, "摘要正文");
  assert.equal(c.messages[2].compacted, 2);
});

test("最后一答续写了一截：这份摘要盖不住新写的，弃掉", async () => {
  const source = messages(),
    c = { messages: [...source] },
    asked = (await f.compactTranscript(source)).join("\n\n");
  source[1].content += "\n\npartialLATER";
  await assert.rejects(() => f.applyCompaction(c, source, asked, "旧摘要"), /又写了新内容/);
  assert.equal(
    c.messages.some(m => m.role === "context"),
    false
  );
});

test("重答、改问换掉了整个消息对象：换掉的正文也算动过，摘要不许落地", async () => {
  const source = messages(),
    asked = (await f.compactTranscript(source)).join("\n\n");
  // 重答：同一 id、新的对象、新的正文（旧对象留在 source 里，仍是开工时的样子）
  const fresh = { id: "a1", role: "assistant", content: "重答了一遍", status: "done" },
    c = { messages: [source[0], fresh] };
  await assert.rejects(() => f.applyCompaction(c, source, asked, "旧摘要"), /又写了新内容/);
  // 改问：把第一问换成新的对象，后面那条仍是原来的对象（旧码正是放过这一种）
  const c2 = { messages: [{ id: "u1", role: "user", content: "换个问法" }, source[1]] };
  await assert.rejects(() => f.applyCompaction(c2, source, asked, "旧摘要"), /又写了新内容/);
});

test("被撮的中间那一条被删掉了：也当改过处理", async () => {
  const source = [
      { id: "u1", role: "user", content: "写一篇" },
      { id: "a1", role: "assistant", content: "写到一半" },
      { id: "u2", role: "user", content: "再补一句" }
    ],
    c = { messages: [{ ...source[0] }, { ...source[2] }] },
    asked = (await f.compactTranscript(source)).join("\n\n");
  await assert.rejects(() => f.applyCompaction(c, source, asked, "旧摘要"), /又写了新内容/);
});

test("期间新添的一问不算动过：分隔之后照旧留着它", async () => {
  const source = messages(),
    c = { messages: [...source.map(m => ({ ...m })), { id: "u2", role: "user", content: "接着问" }] },
    asked = (await f.compactTranscript(source)).join("\n\n");
  await f.applyCompaction(c, source, asked, "摘要正文");
  assert.deepEqual(
    c.messages.map(m => m.role),
    ["user", "assistant", "context", "user"]
  );
});
