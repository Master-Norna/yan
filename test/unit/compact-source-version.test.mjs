// 报告 12：手工撮要期间续写，最后一答原地又写了一截；旧摘要回来时只核「对象还在、后面没新分隔」，
// 照样插过去，把新写的正文挡在分隔之后。更要紧的是重答、改问会整个换掉消息对象——认着开工时的引用，
// 换掉的正文看不见，摘要照样被采纳。回来时按 id 取此刻的那几条，与开工时留下的戳记比。
// 戳记只看消息本身：转写里的附件原件路径、内联预算都取自此刻的环境，不能拿来判「对话改没改」。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./harness.mjs";

const f = load(["applyCompaction", "compactTranscript", "messageStamp", "answerForApi", "setBridge: fn => { bridge = fn; }"]);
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

// 复审（后一半）：转写是异步攒的——补言的原件路径要问桥接。戳记若等攒完才记，
// 记下的就是「攒完之后」的内容，而拿「攒之前」那份内容生成的摘要却会被认下。
// 这条时序在这里没有可注入的模型与桥接来端到端复现，改成盯住源码里的先后：
// 戳必须在 compactTranscript 那一次 await 之前就定下
test("戳记取在攒转写之前：异步那一段里被改的，仍算动过", () => {
  const file = readFileSync(new URL("../../src/14-chat-engine/60-context.js", import.meta.url), "utf8"),
    body = file.slice(file.indexOf("async function compactContext("));
  assert.ok(body.length > 0);
  const stampAt = body.indexOf("source.map(messageStamp)"),
    awaitAt = body.indexOf("await compactTranscript(source)");
  assert.ok(stampAt >= 0, "找不到记戳的那一行");
  assert.ok(awaitAt >= 0, "找不到攒转写的那一次 await");
  assert.ok(stampAt < awaitAt, "先记戳，再去攒转写");
});

// 复审：戳里收的必须是真正进了转写的字段。行迹那几行取 title 与 result（见 stepsDigest），
// 重装取 fold（哪一段被笔记替掉）；漏了它们，实际变了也会当成没变，旧摘要照样落地
test("行迹的题、被盖住的段落变了：也算动过，摘要弃掉", async () => {
  const source = [
      { id: "u1", role: "user", content: "问" },
      {
        id: "a1",
        role: "assistant",
        content: "答",
        steps: [
          { id: "t1", name: "run_command", arguments: "{}", status: "done", title: "跑测试", result: "通过", at: 1 },
          { id: "f1", name: "fold", arguments: "{}", status: "done", note: "笔记", at: 2, fold: { until: 2, to: 2, covered: [] } }
        ]
      }
    ],
    c = { messages: source.map(m => ({ ...m, steps: (m.steps || []).map(step => ({ ...step })) })) },
    stamp = stampOf(source);
  c.messages[1].steps[0].title = "跑另一件事";
  await assert.rejects(() => f.applyCompaction(c, source, stamp, "旧摘要"), /又写了新内容/);
  // 题改回来、换 fold 变：同样算动过
  c.messages[1].steps[0].title = "跑测试";
  await f.applyCompaction(c, source, stamp, "摘要正文");
  const c2 = {
    messages: source.map(m => ({ ...m, steps: (m.steps || []).map(step => ({ ...step, fold: step.fold && { ...step.fold } })) }))
  };
  c2.messages[1].steps[1].fold.until = 1;
  await assert.rejects(() => f.applyCompaction(c2, source, stamp, "旧摘要"), /又写了新内容/);
});

// 复审（#601 之后）：同一处偏移上先笔记、后补言，补言是旧存盘里没记 atSeq 的那一步（按下标排）；
// 撮要期间它被补记成 0（排到笔记前面），重装时它从「保留」变成「裁掉」——转写变了。
// 戳记若还按 Number(atSeq) || 0 折算，两种写法都记 0，转写变了戳却不变，旧摘要照旧被认下。
test("atSeq 从「没写」补成 0：补言由保留变裁掉，摘要弃掉", async () => {
  const NOTE = "再来一句";
  const source = [
    {
      id: "a1",
      role: "assistant",
      content: "abcdef",
      steps: [
        {
          id: "f1",
          name: "fold",
          arguments: "{}",
          status: "done",
          note: "笔记",
          at: 3,
          atSeq: 1,
          fold: { until: 3, to: 2, covered: [] }
        },
        { id: "t1", name: "run_command", arguments: "{}", status: "done", at: 3, atSeq: 2, title: "跑", result: "过" },
        { id: "n1", name: "user_note", arguments: "{}", status: "done", note: NOTE, at: 3, atSeq: null }
      ]
    }
  ];
  const carries = entries => entries.some(entry => JSON.stringify(entry).includes(NOTE));
  assert.ok(carries(await f.answerForApi(source[0])), "开工时这条补言应当留着");
  const c = { messages: source.map(m => ({ ...m, steps: (m.steps || []).map(step => ({ ...step })) })) },
    stamp = stampOf(source);
  c.messages[0].steps[2].atSeq = 0;
  assert.ok(!carries(await f.answerForApi(c.messages[0])), "补记 atSeq 后这条补言应当被裁掉");
  await assert.rejects(() => f.applyCompaction(c, source, stamp, "旧摘要"), /又写了新内容/);
});
