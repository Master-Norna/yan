// 报告 14：补言在拟调用期间先入步骤数组，轮末却先撮要、后递补言；递上时只改正文偏移。
// 重装按数组里排队的位置排，就把后递上的补言排到了笔记前面。按步骤落定的次序排（atSeq），才是模型当时读到的先后。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const f = load(["answerForApi", "foldByModel", "deliverSupplements", "nextStepAtSeq"]);
const text = entry =>
  typeof entry?.content === "string" ? entry.content : (entry?.content || []).map(part => part?.text || "").join("\n");

test("同一正文偏移：先撮要、后递补言，重装也照这个先后", async () => {
  const assistant = { id: "a1", role: "assistant", content: "甲乙", timestamp: "", steps: [] };
  // 拟调用期间进来的补言：先入步骤数组，还没递上
  const note = {
    id: "n1",
    name: "user_note",
    arguments: "{}",
    status: "running",
    note: "再补一句",
    at: 1,
    atSeq: f.nextStepAtSeq(assistant)
  };
  assistant.steps.push(note);
  const job = { queue: [{ user: { content: "再补一句" }, step: note }] };
  // 这一轮模型自己撮了要：步骤在这一轮末尾才落定
  const foldStep = { id: "f1", name: "fold", arguments: "{}", status: "done", note: "工作笔记", at: 2, atSeq: f.nextStepAtSeq(assistant) };
  assistant.steps.push(foldStep);
  const history = [
    { role: "user", content: "问" },
    { role: "assistant", content: "甲乙", tool_calls: [{ id: "f1", type: "function", function: { name: "fold", arguments: "{}" } }] }
  ];
  f.foldByModel(history, { head: 1 }, [foldStep], assistant);
  await f.deliverSupplements(job, history, 24000, assistant);
  assert.equal(note.status, "done");
  assert.ok(note.atSeq > foldStep.atSeq, "递上时应当重新记一次落定次序");

  const parts = await f.answerForApi(assistant, 24000),
    all = parts.map(text).join("\n"),
    noteAt = all.indexOf("工作笔记"),
    sayAt = all.indexOf("再补一句");
  assert.ok(noteAt >= 0 && sayAt >= 0, all);
  assert.ok(!all.includes("甲乙"), all);
  assert.ok(noteAt < sayAt, `笔记应排在补言之前，实际是：${all}`);
  assert.deepEqual(
    parts.map(part => part.role),
    // 撮要替代了原文，重装只含笔记、续写提示和补言
    ["assistant", "user", "user"]
  );
});

test("递上之前写下的话仍在补言之前：at 也照实更新", async () => {
  const assistant = { id: "a2", role: "assistant", content: "先说一句。", timestamp: "", steps: [] };
  const note = {
    id: "n2",
    name: "user_note",
    arguments: "{}",
    status: "running",
    note: "换个做法",
    at: 0,
    atSeq: f.nextStepAtSeq(assistant)
  };
  assistant.steps.push(note);
  const job = { queue: [{ user: { content: "换个做法" }, step: note }] };
  const history = [];
  await f.deliverSupplements(job, history, 24000, assistant);
  assistant.content += "\n\n换好了。";
  const parts = await f.answerForApi(assistant, 24000);
  assert.deepEqual(
    parts.map(part => (part.role === "assistant" ? text(part) : "say")),
    ["先说一句。", "say", "换好了。"]
  );
});

// 报告 14 续：序号随对话存盘。页面重开之后若从零起数，新递上的补言会排到上一回记下的笔记前面。
test("页面重开：新递的补言仍排在旧笔记之后", async () => {
  const assistant = {
    id: "a3",
    role: "assistant",
    content: "甲乙",
    timestamp: "",
    // 上一回存下来的两步：序号很大，页内计数器重开时是零
    steps: [{ id: "f0", name: "fold", arguments: "{}", status: "done", note: "上一回的笔记", at: 1, atSeq: 500 }]
  };
  const note = { id: "n3", name: "user_note", arguments: "{}", status: "running", note: "新补的一句", at: 1 };
  note.atSeq = f.nextStepAtSeq(assistant);
  assistant.steps.push(note);
  assert.ok(note.atSeq > 500, `新递的一步要排在旧笔记之后，实际序号 ${note.atSeq}`);
  const job = { queue: [{ user: { content: "新补的一句" }, step: note }] };
  await f.deliverSupplements(job, [], 24000, assistant);
  const parts = await f.answerForApi(assistant, 24000),
    all = parts.map(text).join("\n");
  assert.ok(all.indexOf("上一回的笔记") < all.indexOf("新补的一句"), all);
});

// 报告线索：旧存盘里没有 atSeq 的步骤按数组下标排（0 起），新步骤从「最大 atSeq + 1」起数（1 起）。
// 两种尺度混在一起时，新递的补言会排到同一偏移上更早落定的步骤前面去。
test("旧存盘没有 atSeq：新递的补言仍排在先落定的步骤之后", async () => {
  const assistant = {
    id: "a4",
    role: "assistant",
    content: "甲",
    timestamp: "",
    // 12-12 之前存下的三步：都没有 atSeq，先后按下标 0、1、2 排
    steps: [
      { id: "s0", name: "run_command", arguments: "{}", status: "done", at: 0, result: "一" },
      { id: "s1", name: "run_command", arguments: "{}", status: "done", at: 0, result: "二" },
      { id: "n1", name: "user_note", arguments: "{}", status: "done", note: "先到的补言", at: 1 }
    ]
  };
  const note = { id: "n4", name: "user_note", arguments: "{}", status: "done", note: "新补的一句", at: 1 };
  note.atSeq = f.nextStepAtSeq(assistant);
  assistant.steps.push(note);
  const parts = await f.answerForApi(assistant, 24000),
    all = parts.map(text).join("\n");
  assert.ok(all.indexOf("先到的补言") < all.indexOf("新补的一句"), `先落定的应先出场，实际是：${all}`);
});

// 旧存盘里 atSeq 也可能显式写成 null（JSON 存得下）：Number(null) 是 0，若按「能转数字就用」，
// 这一步会被当成最先落定的。缺失、显式空值与非数字都算没写，排序与撮要覆盖判同一口径
test("stepSeq：缺失、显式空值与非数字退回下标，显式值照用", () => {
  const g = load(["stepSeq"]);
  assert.equal(g.stepSeq({}, 3), 3);
  assert.equal(g.stepSeq({ atSeq: null }, 3), 3);
  assert.equal(g.stepSeq({ atSeq: Number.NaN }, 3), 3);
  assert.equal(g.stepSeq({ atSeq: "2" }, 3), 2);
  assert.equal(g.stepSeq({ atSeq: 0 }, 3), 0);
});
