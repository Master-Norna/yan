// 后台指令结束的回报：先把可恢复的一份连同投递号写在这一步上，再交给收件口；
// 开页或接手时还没送到的续递，已经送到的清掉记号，按投递号去重。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function fixture() {
  const f = load([
    "watchBackground",
    "settleBackgroundReports",
    `sent: () => window.__sent`,
    `calls: () => window.__calls`,
    `setup: (c, a, step) => {
      window.YAN_PROMPTS = { work: { bgDone: "后台 {{id}} 结束：{{stdout}}" } };
      store = { settings: { activeProfileId: "p" }, profiles: [{ id: "p" }], conversations: [c] };
      activeProfile = () => ({ id: "p" });
      requestJob = () => null;
      bridge = async () => ({ id: "bg1", key: "k", running: false, exitCode: 0, stdout: "done", stderr: "", durationMs: 5, command: "echo hi" });
      holdAwake = () => {};
      renderClepsydra = () => {};
      refreshSteps = () => {};
      workQueueRefresh = () => {};
      markDirty = () => {};
      saveStoreSoon = () => {};
      saveStore = () => window.__calls.push("save");
      mailReport = (conversation, item) => {
        window.__calls.push("mail");
        window.__sent.push(item);
      };
      window.__sent = [];
      window.__calls = [];
    }`
  ]);
  const step = {
      id: "s1",
      name: "run_command",
      status: "running",
      title: "echo hi",
      output: "",
      bg: { id: "bg1", key: "k", state: "running" }
    },
    assistant = { id: "a", role: "assistant", status: "streaming", content: "", steps: [step] },
    conversation = { id: "c", messages: [assistant] };
  f.setup(conversation, assistant, step);
  return { f, step, assistant, conversation };
}

test("桥接回了：回报先落盘再寄，带上稳定投递号", async () => {
  const { f, step, assistant, conversation } = fixture();
  f.watchBackground(conversation, assistant, step);
  await tick();
  assert.equal(step.bg.state, "done");
  assert.equal(typeof step.bg.report.text, "string");
  assert.equal(step.bg.report.relay.delivery, "bg:s1");
  assert.deepEqual(f.calls(), ["save", "mail"]);
  assert.equal(f.sent().length, 1);
  assert.equal(f.sent()[0].report, step.bg.report.text);
});

test("开页时：还没送到的回报续递一次，已经送到的清掉记号不再寄", () => {
  const { f, step, conversation } = fixture();
  step.bg.state = "done";
  step.bg.report = { text: "后台 bg1 结束：done", relay: { step: "s1", title: "bg1", ok: true, kind: "bg", delivery: "bg:s1" } };
  f.settleBackgroundReports(conversation);
  assert.equal(f.sent().length, 1, "没送到就续递");
  assert.equal(f.sent()[0].relay.delivery, "bg:s1");
  assert.ok(step.bg.report, "还没确认送到，记号先留着");

  // 模拟投递已落进对话：它作为一条回报消息存在，投递号相同
  conversation.messages.push({ id: "u", role: "user", content: "后台回报", relay: [step.bg.report.relay] });
  f.settleBackgroundReports(conversation);
  assert.equal(f.sent().length, 1, "已经送到就不再寄");
  assert.equal(step.bg.report, undefined, "记号清掉");
});
