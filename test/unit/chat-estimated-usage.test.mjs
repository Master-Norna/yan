import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("未报用量的一轮估算含系统提示及思绪，不只算正文", async () => {
  const f = load([
    "newTally",
    "runRounds",
    "requestSize",
    `install: () => {
      readReply = async (_p, _h, _s, _o, target, _r, open) => {
        open();
        target.content = "答";
        target.reasoning = "思".repeat(200);
      };
      spendTokens = renderQuota = () => {};
    }`
  ]);
  f.install();
  const history = [{ role: "user", content: "问" }],
    overrides = { systemPrompt: "提示".repeat(100), tools: null },
    target = { id: "a", content: "" },
    tally = f.newTally();
  await f.runRounds(target, history, {
    profile: { id: "p" },
    conversation: { id: "c" },
    host: target,
    signal: new AbortController().signal,
    overrides,
    tally
  });
  assert.equal(tally.usage.prompt_tokens, f.requestSize(history, overrides));
  assert.ok(tally.usage.completion_tokens >= 201);
  assert.equal(tally.estimated, true);
});
