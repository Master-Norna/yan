import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("同一问的文本和提取文本累计扣减内联预算", async () => {
  const { messageForApi } = load(["messageForApi"]);
  const attachments = [
    { id: "a", name: "a.txt", kind: "text", data: "甲".repeat(80) },
    { id: "b", name: "b.pdf", kind: "file", extracted: true, data: "", extractedText: "乙".repeat(80) },
    { id: "c", name: "c.txt", kind: "text", data: "丙".repeat(10) }
  ];
  const entry = await messageForApi({ role: "user", content: "看附件", attachments }, true, 100);
  const text = entry.content.map(part => part.text || "").join("\n");
  assert.ok(text.includes("甲".repeat(80)));
  assert.ok(!text.includes("乙".repeat(80)));
  assert.match(text, /b\.pdf.*过长未随消息附上/);
  assert.ok(text.includes("丙".repeat(10)));
});
