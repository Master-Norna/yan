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

for (const forced of [false, true]) {
  test(`补言${forced ? "立即递送保留尾字" : "自然落点仍裁掉尾字"}`, async () => {
    const f = load([
      "createRoundInbox",
      "newTally",
      "runRounds",
      `install: (inbox, forced) => {
        requestJob = () => inbox;
        readReply = async (_p, _h, _signal, _o, target, _r, open) => {
          open();
          if (inbox.queue.length) {
            target.content = "一句。尾字";
            if (forced) sendSupplementNow();
            else inbox.round.abort();
            throw new DOMException("已停止", "AbortError");
          }
          target.content += "续写";
        };
        deliverSupplements = async job => { job.queue = []; };
        spendTokens = renderQuota = () => {};
      }`
    ]);
    const inbox = f.createRoundInbox(),
      target = { id: "a", content: "" },
      history = [{ role: "user", content: "问" }];
    inbox.queue.push({ user: { content: "补言" } });
    f.install(inbox, forced);
    await f.runRounds(target, history, {
      profile: { id: "p" },
      conversation: { id: "c" },
      host: target,
      signal: inbox.controller.signal,
      overrides: { tools: null },
      tally: f.newTally(),
      inbox
    });
    assert.equal(history[1].content, forced ? "一句。尾字" : "一句。");
    assert.equal(target.content, forced ? "一句。尾字\n\n续写" : "一句。\n\n续写");
  });
}
