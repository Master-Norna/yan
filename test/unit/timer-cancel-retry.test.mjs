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
