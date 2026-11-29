import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("补言重放异常时只恢复未递送项，并保留期间新到的补言", async () => {
  const f = load(["deliverSupplements", "TOOLS"]);
  const first = { report: "先到" },
    bad = { report: "失败", note: { name: "relay_note", status: "running" } },
    last = { report: "后来" },
    fresh = { report: "异步到达" },
    job = { queue: [first, bad, last] },
    history = [];
  f.TOOLS.get("relay_note").replay = async () => {
    job.queue.push(fresh);
    throw Error("重放失败");
  };
  await assert.rejects(f.deliverSupplements(job, history, 100, { content: "" }), /重放失败/);
  assert.deepEqual(history, [{ role: "user", content: "先到" }]);
  assert.deepEqual(job.queue, [bad, last, fresh]);
  assert.equal(bad.note.status, "running");
});

test("未递送的多份引文回到草稿时均保留", () => {
  const f = load([
    "settleSupplements",
    "draftKey",
    "drafts: () => store.drafts",
    `setup: c => {
      store = { settings: {}, conversations: [c], drafts: {} };
      toast = restoreDraft = () => {};
    }`
  ]);
  const assistant = { id: "a", status: "stopped", steps: [{ id: "n1" }, { id: "n2" }] },
    c = { id: "c", messages: [assistant] };
  f.setup(c);
  const job = {
    queue: [
      { user: { content: "改一", quote: { text: "引文一" } }, step: { id: "n1" } },
      { user: { content: "改二", quote: { text: "引文二" } }, step: { id: "n2" } }
    ]
  };
  f.settleSupplements(c, assistant, job, {});
  const draft = f.drafts()[f.draftKey("c")];
  assert.match(draft.text, /> 引文一\n\n改一/);
  assert.match(draft.text, /> 引文二\n\n改二/);
});
