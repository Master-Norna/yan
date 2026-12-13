// 报告 12：手工撮要期间续写，最后一答原地又写了一截；旧摘要回来时只核「对象还在、后面没新分隔」，
// 照样插过去，把新写的正文挡在分隔之后。更要紧的是重答、改问会整个换掉消息对象——认着开工时的引用，
// 换掉的正文看不见，摘要照样被采纳。回来时按 id 取此刻的那几条，与开工时留下的戳记比。
// 戳记只看消息本身：转写里的附件原件路径、内联预算都取自此刻的环境，不能拿来判「对话改没改」。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const f = load(["applyCompaction", "compactTranscript", "messageStamp", "setBridge: fn => { bridge = fn; }"]);
const messages = () => [
  { id: "u1", role: "user", content: "写一篇" },
  { id: "a1", role: "assistant", content: "写到一半", status: "stopped" }
];
const stampOf = source => source.map(f.messageStamp).join(",");

test("被撮的几条没动过：摘要照收，分隔插在最后被撮的那一条之后", async () => {
  const source = messages(),
    next = { id: "u2", role: "user", content: "接着问" },
    c = { messages: [...source, { ...next }] },
    stamp = stampOf(source);
  await f.applyCompaction(c, source, stamp, "摘要正文");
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
    stamp = stampOf(source);
  source[1].content += "\n\npartialLATER";
  await assert.rejects(() => f.applyCompaction(c, source, stamp, "旧摘要"), /又写了新内容/);
  assert.equal(
    c.messages.some(m => m.role === "context"),
    false
  );
});

test("重答、改问换掉了整个消息对象：换掉的正文也算动过，摘要不许落地", async () => {
  const source = messages(),
    stamp = stampOf(source);
  // 重答：同一 id、新的对象、新的正文（旧对象留在 source 里，仍是开工时的样子）
  const fresh = { id: "a1", role: "assistant", content: "重答了一遍", status: "done" },
    c = { messages: [source[0], fresh] };
  await assert.rejects(() => f.applyCompaction(c, source, stamp, "旧摘要"), /又写了新内容/);
  // 改问：把第一问换成新的对象，后面那条仍是原来的对象（旧码正是放过这一种）
  const c2 = { messages: [{ id: "u1", role: "user", content: "换个问法" }, source[1]] };
  await assert.rejects(() => f.applyCompaction(c2, source, stamp, "旧摘要"), /又写了新内容/);
});

test("被撮的中间那一条被删掉了：也当改过处理", async () => {
  const source = [
      { id: "u1", role: "user", content: "写一篇" },
      { id: "a1", role: "assistant", content: "写到一半" },
      { id: "u2", role: "user", content: "再补一句" }
    ],
    c = { messages: [{ ...source[0] }, { ...source[2] }] },
    stamp = stampOf(source);
  await assert.rejects(() => f.applyCompaction(c, source, stamp, "旧摘要"), /又写了新内容/);
});

test("期间新添的一问不算动过：分隔之后照旧留着它", async () => {
  const source = messages(),
    c = { messages: [...source.map(m => ({ ...m })), { id: "u2", role: "user", content: "接着问" }] },
    stamp = stampOf(source);
  await f.applyCompaction(c, source, stamp, "摘要正文");
  assert.deepEqual(
    c.messages.map(m => m.role),
    ["user", "assistant", "context", "user"]
  );
});

// 报告线索：转写里补言的原件路径取自桥接、附件内联预算取自当前模型。撮要五分钟里桥接抖一下或换了模型，
// 同一份对话会攒出不同的字；旧码按转写逐字比，于是把好好的摘要弃掉。现在只比消息本身。
test("外部取值变了、消息没变：摘要照收", async () => {
  const source = [
      { id: "u1", role: "user", content: "看看这个包" },
      {
        id: "a1",
        role: "assistant",
        content: "看完了。",
        steps: [
          {
            id: "n1",
            name: "user_note",
            arguments: "{}",
            status: "done",
            note: "顺手把包也解了",
            at: 4,
            attachments: [{ id: "z1", name: "a.zip", kind: "file", size: 10 }]
          }
        ]
      }
    ],
    c = { messages: [...source] },
    stamp = stampOf(source);
  let places = {};
  f.setBridge(async route => {
    if (route === "/api/files/paths") return { paths: places };
    if (route === "/api/files/path") {
      if (!places.z1) throw Error("桥接忙");
      return { path: places.z1 };
    }
    throw Error(`意外的路由：${route}`);
  });
  // 开工时：原件路径取不到，转写里写「暂不可用」
  const first = (await f.compactTranscript(source)).join("\n\n");
  assert.match(first, /暂不可用/);
  // 五分钟里桥接缓过来了：此刻再攒一遍会不一样——旧码据此把摘要弃掉
  places = { z1: "D:\\言\\附件\\a.zip" };
  const again = (await f.compactTranscript(source)).join("\n\n");
  assert.notEqual(again, first);
  await f.applyCompaction(c, source, stamp, "摘要正文");
  assert.equal(c.messages.filter(m => m.role === "context").length, 1);
  assert.equal(c.messages.find(m => m.role === "context").summary, "摘要正文");
});
