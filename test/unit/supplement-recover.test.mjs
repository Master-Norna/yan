// 刷新时还挂在「待寄」的补言：放回案上，与后来写下的草稿、引文、附件合并；已递到模型的不要再放回。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const setup = () => `
  store = {
    settings: {},
    conversations: [c],
    drafts: { [c.id]: { text: "后来写的", attachments: [{ id: "later", name: "后来.txt" }], quote: null } }
  };
  currentId = c.id;
  view = "chat";
  restoreDraft = () => {};
  toast = () => {
    throw Error("恢复补言不该弹提示");
  };
`;

test("刷新后未递出的补言放回案上，与已有的草稿、引文、附件合并", () => {
  const f = load(["recoverConversation", "drafts: () => store.drafts", `setup: c => { ${setup()} }`]);
  const assistant = {
    id: "a",
    role: "assistant",
    status: "streaming",
    content: "半截",
    steps: [
      {
        id: "n1",
        name: "user_note",
        status: "running",
        note: "补一句",
        quote: { text: "引文" },
        attachments: [{ id: "a1", name: "补言.txt" }]
      },
      { id: "t1", name: "run_command", status: "running", arguments: "{}" }
    ]
  };
  const conversation = { id: "c", messages: [assistant] };
  f.setup(conversation);
  assert.equal(f.recoverConversation(conversation), true);
  assert.equal(assistant.status, "interrupted");
  assert.deepEqual(
    assistant.steps.map(step => step.id),
    ["t1"],
    "待寄那一步从行迹里撤下，其余步骤照常收束"
  );
  assert.equal(assistant.steps[0].status, "error");
  const draft = f.drafts().c;
  assert.equal(draft.text, "后来写的\n\n> 引文\n\n补一句");
  assert.deepEqual(
    draft.attachments.map(file => file.id),
    ["later", "a1"]
  );
  assert.equal(draft.quote, null);
});

test("只有附件、没有正文也没有引文的补言也放回", () => {
  const f = load(["recoverConversation", "drafts: () => store.drafts", `setup: c => { ${setup()} }`]);
  const assistant = {
    id: "a",
    role: "assistant",
    status: "streaming",
    content: "",
    steps: [{ id: "n1", name: "user_note", status: "running", note: "", attachments: [{ id: "only", name: "只带了件.csv" }] }]
  };
  const conversation = { id: "c", messages: [assistant] };
  f.setup(conversation);
  assert.equal(f.recoverConversation(conversation), true);
  assert.deepEqual(
    f.drafts().c.attachments.map(file => file.id),
    ["later", "only"]
  );
  assert.equal(f.drafts().c.text, "后来写的");
});

test("已经递到模型的补言不再放回案上", () => {
  const f = load(["recoverConversation", "drafts: () => store.drafts", `setup: c => { ${setup()} }`]);
  const assistant = {
    id: "a",
    role: "assistant",
    status: "complete",
    content: "写完了",
    steps: [{ id: "n1", name: "user_note", status: "done", note: "已递" }]
  };
  const conversation = { id: "c", messages: [assistant] };
  f.setup(conversation);
  assert.equal(f.recoverConversation(conversation), false);
  assert.equal(assistant.steps[0].status, "done");
  assert.equal(f.drafts().c.text, "后来写的");
});

test("只有引文、没有正文的补言也放回", () => {
  const f = load(["recoverConversation", "drafts: () => store.drafts", `setup: c => { ${setup()} }`]);
  const assistant = {
    id: "a",
    role: "assistant",
    status: "streaming",
    content: "",
    steps: [{ id: "n1", name: "user_note", status: "running", note: "", quote: { text: "只引了这一句" } }]
  };
  const conversation = { id: "c", messages: [assistant] };
  f.setup(conversation);
  assert.equal(f.recoverConversation(conversation), true);
  assert.equal(f.drafts().c.text, "后来写的\n\n> 只引了这一句\n\n请就所引用的内容作答。");
});
