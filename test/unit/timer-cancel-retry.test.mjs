import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { load } from "./harness.mjs";

const createTimers = createRequire(import.meta.url)("../../server/timers.js");

const flush = () => new Promise(resolve => setImmediate(resolve));

function page(cancel) {
  const calls = [],
    notices = [],
    paints = [],
    f = load([
      "store",
      "bootstrap",
      "releaseBackground",
      `install: (bridgeStub, say, paint) => {
        storeBridge = bridgeStub;
        toast = say;
        refreshSteps = paint;
        markDirty = saveStore = renderClepsydra = () => {};
        setTimeout = fn => queueMicrotask(fn);
      }`
    ]),
    scope = { root: "A" },
    step = { id: "retired-step", timer: { id: "t1", state: "waiting" }, result: "t1 · 等候" },
    answer = { steps: [step] },
    c = { id: "talk", messages: [answer], forks: [] };
  f.bootstrap.store = scope;
  f.store.conversations = [c];
  f.install(
    async (route, body) => {
      calls.push({ route, body, root: f.bootstrap.store.root });
      return cancel(calls.length, f, body);
    },
    text => notices.push(text),
    owner => paints.push(owner)
  );
  return { ...f, c, answer, step, calls, notices, paints };
}

test("自动撤约遇到一次写簿失败会重试，仅凭步骤撤掉旧周期约，收到回执才标已取消", async () => {
  const f = page(async n => {
    if (n === 1) throw Error("写簿失败");
    return { found: true };
  });
  f.releaseBackground(f.c, [f.answer]);
  assert.equal(f.step.timer.state, "waiting", "桥接未回不能先说已经撤了");
  f.c.messages = [{ steps: [{ id: "new-step", timer: { id: "t1", state: "waiting" } }] }];
  f.c.forks = [{ messages: [f.answer] }];
  await flush();
  assert.equal(f.calls.length, 2);
  for (const call of f.calls) {
    assert.deepEqual(call, { route: "/api/timer/cancel", body: { to: "talk", step: "retired-step" }, root: "A" });
  }
  assert.equal(f.step.timer.state, "stopped");
  assert.equal(f.c.messages[0].steps[0].timer.state, "waiting");
  assert.deepEqual(f.paints, [f.answer]);
  assert.deepEqual(f.notices, []);
});

test("撤约一直写不成时有限次重试，提示未确认，不记成已取消", async () => {
  const f = page(async () => {
    throw Error("写簿失败");
  });
  f.releaseBackground(f.c, [f.answer]);
  await flush();
  assert.equal(f.calls.length, 3);
  assert.equal(f.step.timer.state, "waiting");
  assert.equal(f.notices.length, 1);
  assert.match(f.notices[0], /未能确认.*t1/);
});

test("换存储根后旧约不向新根重试，也不改新根的同号记录", async () => {
  const f = page(async (_, scope) => {
    scope.bootstrap.store = { root: "B" };
    throw Error("旧根断线");
  });
  f.releaseBackground(f.c, [f.answer]);
  await flush();
  assert.equal(f.calls.length, 1);
  assert.equal(f.step.timer.state, "waiting");
  assert.deepEqual(f.notices, []);
});

test("一次撤约请求在途时再次收同一步不另排一轮", async () => {
  const pending = Promise.withResolvers(),
    f = page(() => pending.promise);
  f.releaseBackground(f.c, [f.answer]);
  f.releaseBackground(f.c, [f.answer]);
  assert.equal(f.calls.length, 1);
  pending.resolve({ found: false });
  await flush();
  assert.equal(f.step.timer.state, "stopped");
});

test("别页同步换掉对话对象后，旧撤约回执不能覆写那份新对象", async () => {
  const pending = Promise.withResolvers(),
    f = page(() => pending.promise);
  f.releaseBackground(f.c, [f.answer]);
  const fresh = structuredClone(f.c);
  f.store.conversations = [fresh];
  pending.resolve({ found: true });
  await flush();
  assert.equal(f.step.timer.state, "waiting");
  assert.equal(fresh.messages[0].steps[0].timer.state, "waiting");
  assert.deepEqual(f.paints, []);
});

test("首撤落盘失败后，第二次实际从约簿移除周期约，不碰同段其它约", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yan-cancel-retry-")),
    book = path.join(home, "约.json"),
    { routes } = createTimers({ home: () => home, known: () => true, route: handle => handle, start: false }),
    due = Date.now() + 60000;
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const add = step => routes["POST /api/timer/set"]({ to: "talk", step, due, every: 60000 }),
    retired = add("retired-step"),
    kept = add("kept-step"),
    rename = fs.renameSync;
  let writes = 0;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === book && ++writes === 1) throw Object.assign(Error("约簿暂不可写"), { code: "EIO" });
    return rename(from, to);
  });
  const f = page((_, _state, body) => routes["POST /api/timer/cancel"](body));
  assert.equal(retired.id, f.step.timer.id);
  f.releaseBackground(f.c, [f.answer]);
  await flush();
  assert.equal(f.calls.length, 2);
  assert.equal(writes, 2);
  assert.equal(f.step.timer.state, "stopped");
  assert.deepEqual(JSON.parse(fs.readFileSync(book, "utf8")).timers, [kept]);
});

function deliveryPage(bridge, claim = async () => true) {
  const alarms = [],
    turns = [],
    when = 1700000000000,
    step = { id: "retired-step", timer: { id: "t1", state: "waiting", due: when, every: 60000 } },
    answer = { id: "old", role: "assistant", timestamp: "1", steps: [step] },
    other = { id: "new", role: "assistant", timestamp: "2", steps: [] },
    c = { id: "talk", messages: [answer], forks: [{ id: "other", parentId: null, messages: [other] }] },
    f = load([
      "store",
      "switchBranch",
      "deliverTimer",
      "listenTimers",
      `install: (onBridge, onClaim, alarms, turns) => {
        bootstrap.store = { root: "A" };
        storeBridge = onBridge;
        claimTurn = onClaim;
        document = { ...document, querySelector: () => null };
        sidePanelOpen = () => false;
        chatsOnline = () => true;
        followConversations = async ([id]) => ({ items: [{ id, savedAt: 1, conversation: structuredClone(store.conversations[0]) }] });
        markDirty = saveStore = refreshSteps = renderClepsydra = renderConversation = toast = () => {};
        activeProfile = () => ({ id: "model" });
        quotaBlocked = () => false;
        prompt = () => "到点";
        startTurn = (_c, user) => turns.push(user);
        setTimeout = fn => alarms.push(fn);
      }`
    ]),
    fired = { id: "f-1", to: c.id, timer: { id: "t1", step: step.id, note: "到点", due: when, late: 0, next: when + 60000 } };
  f.store.conversations = [c];
  f.install(bridge, claim, alarms, turns);
  return { ...f, c, answer, other, step, fired, alarms, turns };
}

test("已入信箱的周期回报等认领时切走再切回，撤约回话前不得叫醒", async () => {
  const cancellation = Promise.withResolvers(),
    lease = Promise.withResolvers(),
    f = deliveryPage(
      () => cancellation.promise,
      () => lease.promise
    );
  f.deliverTimer(f.fired);
  assert.equal(f.alarms.length, 1, "到点回报已经入信箱");
  f.alarms.shift()();
  f.switchBranch(f.c, 0, 1);
  f.switchBranch(f.c, 0, -1);
  assert.equal(f.c.messages[0], f.answer);
  assert.equal(f.step.timer.state, "waiting");
  lease.resolve(true);
  await flush();
  assert.equal(f.turns.length, 0, "等待撤约的步骤即使回到眼前也不叫醒");
  cancellation.resolve({ found: true });
  await flush();
  assert.equal(f.step.timer.state, "stopped");
});

for (const returnToOld of [true, false])
  test(`精确认领回话在途时切走旧版${returnToOld ? "再切回" : "并留在新版"}：未撤成时既不递送也不确认`, { timeout: 5000 }, async () => {
    const reachedTake = Promise.withResolvers(),
      claim = Promise.withResolvers(),
      cancellation = Promise.withResolvers(),
      nextWait = Promise.withResolvers(),
      calls = [];
    let waits = 0;
    const f = deliveryPage(async route => {
      calls.push(route);
      if (route.endsWith("/cancel")) return cancellation.promise;
      if (route.endsWith("/wait")) {
        if (++waits === 1) return { fired: [f.fired] };
        nextWait.resolve();
        return new Promise(() => {});
      }
      if (route.endsWith("/take")) {
        reachedTake.resolve();
        return claim.promise;
      }
      if (route.endsWith("/ack")) return { acknowledged: [f.fired.id] };
      throw Error(`未预期的路由 ${route}`);
    });
    if (!returnToOld) f.switchBranch(f.c, 0, 1);
    void f.listenTimers();
    await reachedTake.promise;
    if (returnToOld) {
      f.switchBranch(f.c, 0, 1);
      f.switchBranch(f.c, 0, -1);
    }
    assert.equal(f.c.messages[0], returnToOld ? f.answer : f.other);
    assert.equal(f.step.timer.state, "waiting");
    claim.resolve({ fired: [f.fired] });
    await nextWait.promise;
    assert.equal(f.alarms.length, 0, "不能把正在撤约的回报放入信箱");
    assert.equal(f.step.timer.due, f.fired.timer.due, "不能推进正在撤约的签");
    assert.ok(!calls.includes("/api/timer/ack"), "不能把尚未撤成的约当成已撤而清掉到点正本");
    cancellation.resolve({ found: true });
    await flush();
    assert.equal(f.step.timer.state, "stopped");
  });

test("撤约三次都失败后，当前版本的周期约仍可由桥接重递", async () => {
  let attempts = 0;
  const f = deliveryPage(async route => {
    assert.equal(route, "/api/timer/cancel");
    attempts += 1;
    throw Error("约簿暂不可写");
  });
  f.switchBranch(f.c, 0, 1);
  f.switchBranch(f.c, 0, -1);
  await flush();
  assert.equal(attempts, 1);
  f.deliverTimer(f.fired);
  assert.equal(f.step.timer.due, f.fired.timer.due, "退避等候时也不投递或推进下一回");
  for (const expected of [2, 3]) {
    assert.equal(f.alarms.length, 1, "只排下一次撤约重试，没有另起一答");
    f.alarms.shift()();
    await flush();
    assert.equal(attempts, expected);
  }
  assert.equal(f.alarms.length, 0, "第三次失败后不再自行重试");
  assert.equal(f.step.timer.state, "waiting");
  f.deliverTimer(f.fired);
  assert.equal(f.alarms.length, 1, "未撤成的约回到正常投递");
  f.alarms.shift()();
  await flush();
  assert.equal(f.turns.length, 1);
});
