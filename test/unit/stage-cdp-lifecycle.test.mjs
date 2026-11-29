import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

function fixture(send) {
  const f = load([
    "stage",
    "stageSend",
    "stageMessage",
    `setup: send => { stage.ws = { readyState: 1, send }; }`
  ]);
  f.setup(send);
  return f;
}

test("CDP 超时清除等待项，迟到响应不复活请求", async () => {
  let id;
  const f = fixture(data => (id = JSON.parse(data).id));
  const hold = setTimeout(() => {}, 100);
  try {
    await assert.rejects(f.stageSend("Target.getTargets", {}, "", 5), /CDP timeout/);
    assert.equal(f.stage.pending.size, 0);
    f.stageMessage({ id, result: {} });
    assert.equal(f.stage.pending.size, 0);
  } finally {
    clearTimeout(hold);
  }
});

test("CDP 同步发送失败也清除等待项", async () => {
  const f = fixture(() => {
    throw Error("closed");
  });
  await assert.rejects(f.stageSend("Target.getTargets"), /closed/);
  assert.equal(f.stage.pending.size, 0);
});

test("CDP 正常响应清除等待项", async () => {
  let id;
  const f = fixture(data => (id = JSON.parse(data).id));
  const pending = f.stageSend("Target.getTargets");
  f.stageMessage({ id, result: { targetInfos: [] } });
  assert.deepEqual(await pending, { targetInfos: [] });
  assert.equal(f.stage.pending.size, 0);
});
