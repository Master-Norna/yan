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

function deliveryFixture() {
  const f = load([
    "resumeBackgroundReport",
    "settleBackgroundReports",
    `sent: () => window.__sent`,
    `setup: () => {
      window.__sent = [];
      refreshSteps = () => {
        window.__painted = (window.__painted || 0) + 1;
      };
      window.__painted = 0;
      mailReport = (_conversation, item) => window.__sent.push(item);
    }`
  ]);
  // 真实形状：后台指令是帮手跑的，回报记在帮手的内层 run_command 那一步上；外层 delegate 的 step 上没有 bg
  const inner = {
      id: "inner1",
      name: "run_command",
      status: "done",
      title: "echo hi",
      scope: "sub-1",
      bg: {
        id: "bg1",
        key: "k",
        state: "done",
        report: { text: "后台 bg1 结束：done", relay: { step: "inner1", title: "bg1", ok: true, kind: "bg", delivery: "bg:inner1" } }
      }
    },
    sub = { id: "sub-1", helper: "sub-1", content: "", reasoning: "", steps: [inner], status: "streaming" },
    step = { id: "s1", name: "delegate", status: "interrupted", title: "helper", sub },
    host = { id: "a", role: "assistant", content: "", steps: [step] },
    conversation = { id: "c", messages: [host] },
    box = { queue: [], sub, host };
  f.setup();
  return { f, conversation, box, step, host, inner, sub };
}

test("刷新后手动续原趟：没寄出的后台回报补进这名帮手的收件口", () => {
  const { f, conversation, box, step, sub } = deliveryFixture();
  f.resumeBackgroundReport(conversation, box, step);
  assert.equal(box.queue.length, 1, "只补这一份");
  assert.equal(box.queue[0].report, "后台 bg1 结束：done");
  assert.equal(box.queue[0].relay.delivery, "bg:inner1");
  assert.equal(box.queue[0].note.name, "relay_note");
  assert.equal(box.queue[0].note.status, "running", "递上之前仍挂着待寄");
  assert.ok((sub.steps || []).includes(box.queue[0].note), "行迹里落在帮手自己的时间线上");
});

test("续上原趟：已送达的、收件口里排着的都不重寄，没有副本的不凭空造", () => {
  // 已送达：帮手内层已有同投递号的完成签（原先只看消息顶层，这一份会重复入队）
  const first = deliveryFixture();
  first.sub.steps.push({ id: "n1", name: "relay_note", status: "done", relay: { delivery: "bg:inner1" } });
  first.f.resumeBackgroundReport(first.conversation, first.box, first.step);
  assert.equal(first.box.queue.length, 0, "按投递号认过的不再寄第二回");

  const second = deliveryFixture();
  second.box.queue.push({ report: "x", relay: { delivery: "bg:inner1" } });
  second.f.resumeBackgroundReport(second.conversation, second.box, second.step);
  assert.equal(second.box.queue.length, 1, "同一份已在收件口里排着");

  const third = deliveryFixture();
  delete third.inner.bg.report;
  third.f.resumeBackgroundReport(third.conversation, third.box, third.step);
  assert.equal(third.box.queue.length, 0, "没有副本就没有可补的");
});

test("开页时：帮手内层已有送达签的不再续递，记号清掉", () => {
  const { f, conversation, inner, sub } = deliveryFixture();
  sub.steps.push({ id: "n1", name: "relay_note", status: "done", relay: { delivery: "bg:inner1" } });
  f.settleBackgroundReports(conversation);
  assert.equal(f.sent().length, 0, "已经送到就不再寄");
  assert.equal(inner.bg.report, undefined, "记号清掉");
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
