import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("旁注草稿归属同一对话的同一条注，换根不沿用", () => {
  const a = { id: "a", threads: [{ id: "1" }, { id: "2" }] },
    b = { id: "b", threads: [{ id: "1" }] },
    input = { value: "", style: {}, scrollHeight: 40 };
  const f = load([
    "switchSideDraft",
    "setup: (chats, input) => { store.conversations = chats; document.querySelector = () => input; grow = () => {}; }",
    "move: () => { bootstrap.store = { root: 'b' }; }"
  ]);
  f.setup([a, b], input);
  f.switchSideDraft(a, a.threads[0]);
  input.value = "第一条";
  f.switchSideDraft(a, a.threads[0]);
  assert.equal(input.value, "第一条");
  f.switchSideDraft(a, a.threads[1]);
  assert.equal(input.value, "");
  input.value = "第二条";
  f.switchSideDraft(b, b.threads[0]);
  assert.equal(input.value, "");
  f.switchSideDraft(a, a.threads[0]);
  assert.equal(input.value, "第一条");
  f.switchSideDraft(null, null);
  f.switchSideDraft(a, a.threads[1]);
  assert.equal(input.value, "第二条");
  f.move();
  f.switchSideDraft(a, a.threads[0]);
  assert.equal(input.value, "");
});
