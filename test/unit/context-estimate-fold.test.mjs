// 右下角的上下文计数要与真正重装的那一份同源：撮过要的一答，重装只从笔记之后接上（见 14-chat-engine/00-history.js 的 answerParts），
// 估算却按整段正文算，读数就虚高——照这个数按下的「自动压前文」会在下一问其实很小时也发一次摘要请求。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./harness.mjs";

const win = { YAN_PROMPTS: {} };
new Function("window", readFileSync(new URL("../../prompts/work.js", import.meta.url), "utf8"))(win);

function fixture() {
  const f = load([
    "contextEstimate",
    "estimateText",
    "ledgerNoteText",
    "intentNote",
    "asIntent",
    "applyIntentOps",
    "ledgers",
    "intents",
    `setup: prompts => {
      Object.assign(PROMPTS, prompts);
      systemPrompt = () => "";
      toolDefinitions = () => null;
    }`
  ]);
  f.setup(win.YAN_PROMPTS);
  return f;
}

const profile = { id: "p", contextWindow: 32000 },
  conversation = (content, steps) => ({
    id: "c",
    messages: [
      { id: "u1", role: "user", content: "接着做", attachments: [] },
      { id: "a1", role: "assistant", content, steps }
    ]
  }),
  foldStep = (until, note = "前文已撮要") => ({
    id: "f1",
    name: "fold",
    status: "done",
    at: until,
    atSeq: 0,
    note,
    fold: { until, covered: [] }
  });

test("撮要盖住的正文不再按全文计入估算", () => {
  const f = fixture(),
    long = "甲".repeat(3000),
    before = f.contextEstimate(conversation(long, []), "", null, profile),
    after = f.contextEstimate(conversation(long, [foldStep(long.length)]), "", null, profile);
  assert.ok(before - after > f.estimateText(long) * 0.9, `撮要前后的读数应差出那段正文：${before} → ${after}`);
});

test("笔记之后接着写的正文照样计入", () => {
  const f = fixture(),
    head = "甲".repeat(1000),
    tail = "乙".repeat(400),
    folded = f.contextEstimate(conversation(head, [foldStep(head.length)]), "", null, profile),
    more = f.contextEstimate(conversation(head + tail, [foldStep(head.length)]), "", null, profile);
  assert.equal(more - folded, f.estimateText(tail), "边界之后的那一段要照原样算进去");
});
