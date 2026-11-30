import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("点名长技能没有翻阅工具时保留草稿，普通文本附件不受影响", () => {
  const f = load(["skillAttachmentsReadable", "setup: () => { presetOf = () => null; }"]);
  f.setup();
  const skill = { skill: "demo", tokens: 5000, size: 20000 },
    disabled = { tools: false, contextWindow: 20000 },
    enabled = { tools: true, contextWindow: 20000 },
    conversation = { messages: [] };
  assert.equal(f.skillAttachmentsReadable([skill], disabled, conversation), false);
  assert.equal(f.skillAttachmentsReadable([{ ...skill, tokens: 100 }], disabled, conversation), true);
  assert.equal(f.skillAttachmentsReadable([{ ...skill, skill: undefined }], disabled, conversation), true);
  assert.equal(f.skillAttachmentsReadable([skill], enabled, conversation), true);
  assert.equal(f.skillAttachmentsReadable([skill], enabled, conversation, false), false);
  assert.equal(f.skillAttachmentsReadable([skill], enabled, conversation, true), true);
});
