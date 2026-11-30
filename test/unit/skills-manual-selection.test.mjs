import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("只凭点名的技能不参加文档匹配，点名后才能翻参考", async () => {
  const f = load([
    "availableDocuments",
    "TOOLS",
    `setup: () => {
      archiveEntries = [];
      skillSet = { home: "E:/skills", skills: [{ name: "manual", dir: "E:/skills/manual", manual: true,
        files: [{ path: "SKILL.md" }, { path: "references/help.md" }] }] };
      bridge = async () => ({ text: "参考" });
    }`
  ]);
  f.setup();
  const conversation = { messages: [] };
  assert.deepEqual(f.availableDocuments(conversation), []);
  assert.equal((await f.TOOLS.get("read_document").run({}, { name: "manual" }, { conversation })).ok, false);
  conversation.messages.push({ role: "user", attachments: [{ id: "a", name: "manual.md", kind: "text", skill: "manual" }] });
  assert.equal(f.availableDocuments(conversation).filter(doc => doc.kind === "skill").length, 2);
  assert.equal((await f.TOOLS.get("read_document").run({}, { name: "manual/references/help.md" }, { conversation })).ok, true);
  conversation.messages.push({ role: "user", content: "另一问" });
  assert.equal(f.availableDocuments(conversation).filter(doc => doc.kind === "skill").length, 0);
  const note = { name: "user_note", status: "running", attachments: [{ id: "b", name: "manual.md", kind: "text", skill: "manual" }] };
  conversation.messages.push({ role: "assistant", steps: [note] });
  assert.equal(f.availableDocuments(conversation).filter(doc => doc.kind === "skill").length, 0);
  note.status = "done";
  assert.equal(f.availableDocuments(conversation).filter(doc => doc.kind === "skill").length, 2);
  assert.ok(f.availableDocuments(conversation).some(doc => doc.id === "b"));
});
