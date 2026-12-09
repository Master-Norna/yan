import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const due = Date.UTC(2030, 0, 1);

function fixture({ timer = {}, relay = null, timers = [] } = {}) {
  const f = load([
    "store",
    "reconcileTimers",
    "deliverTimer",
    `install: (timers, mail) => {
      storeBridge = async () => ({ timers, seq: 8 });
      markDirty = saveStore = refreshSteps = renderClepsydra = () => {};
      mailReport = (_c, item) => mail.push(item);
    }`
  ]);
  const mail = [],
    step = { id: "step", name: "set_timer", timer: { id: "t2", due, state: "waiting", ...timer } },
    answer = { id: "answer", role: "assistant", steps: [step] },
    chat = { id: "copied", messages: [answer] };
  if (relay) chat.messages.push(relay);
  f.store.conversations = [chat];
  f.install(timers, mail);
  return { ...f, step, chat, mail };
}

const proof = { kind: "timer", step: "step", ok: true, delivery: "f-durable" };

test("仅复制对话时，目标约簿的序号覆盖旧号也不能证明叫过", async () => {
  const f = fixture();
  await f.reconcileTimers();
  assert.equal(f.step.timer.state, "missing");
  assert.equal(f.step.timer.due, due);
  assert.equal(f.step.result, "t2 · 未恢复");
});

test("已记录同一步骤的单次定时回报，开页仍能确认叫过", async () => {
  for (const relay of [
    { id: "wake", role: "user", relay: [proof] },
    { id: "another", role: "assistant", steps: [{ name: "relay_note", status: "done", relay: proof }] }
  ]) {
    const f = fixture({ relay });
    await f.reconcileTimers();
    assert.equal(f.step.timer.state, "done");
    assert.equal(f.step.result, "t2 · 已叫过");
  }
});

test("别步的回报、未交的回报和周期约的上一回都不能证明已经结清", async () => {
  for (const options of [
    { relay: { id: "wake", role: "user", relay: [{ ...proof, step: "other" }] } },
    { relay: { id: "answer2", role: "assistant", steps: [{ name: "relay_note", status: "running", relay: proof }] } },
    { timer: { every: 60000 }, relay: { id: "wake", role: "user", relay: [proof] } }
  ]) {
    const f = fixture(options);
    await f.reconcileTimers();
    assert.equal(f.step.timer.state, "missing");
  }
});

test("簿上正排着同一步骤，照常使用当前的到点时刻", async () => {
  const f = fixture({ timers: [{ to: "copied", id: "t2", step: "step", due: due + 60000 }] });
  await f.reconcileTimers();
  assert.equal(f.step.timer.state, "waiting");
  assert.equal(f.step.timer.due, due + 60000);
});

test("已到点但开页还没收到的单次约，在收到精确到步骤的回报后可确认叫过", async () => {
  const f = fixture();
  await f.reconcileTimers();
  assert.equal(f.step.timer.state, "missing");
  f.deliverTimer({ id: "f-pending", to: f.chat.id, timer: { id: "t2", step: "step", note: "到点", due, late: 0 } });
  assert.equal(f.step.timer.state, "done");
  assert.equal(f.mail[0]?.relay.step, "step");
});

test("没有步骤的旧回报，须有吻合的建约时间才可认回开页时未确认的候", async () => {
  for (const created of [null, 13, 12]) {
    const f = fixture({ timer: { created: 12 } });
    await f.reconcileTimers();
    assert.equal(f.step.timer.state, "missing");
    f.deliverTimer({
      id: "f-legacy",
      to: f.chat.id,
      timer: { id: "t2", ...(created == null ? {} : { created }), note: "到点", due, late: 0 }
    });
    assert.equal(f.step.timer.state, created === 12 ? "done" : "missing");
    assert.equal(f.mail[0]?.relay.step, created === 12 ? "step" : undefined);
  }
});
