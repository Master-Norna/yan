import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { createRequire } from "node:module";
import { load } from "./harness.mjs";

const createTimers = createRequire(import.meta.url)("../../server/timers.js"),
  when = Date.now() + 60000;
const step = (id, state = "waiting") => ({ id, name: "set_timer", timer: { id: "t1", state, due: when } });
const chat = (...steps) => ({ id: "chat", messages: [{ id: "answer", role: "assistant", steps }], forks: [] });
const fired = (stepId, next) => ({ id: "f-one", to: "chat", timer: { id: "t1", step: stepId, note: "到点", due: when, late: 0, next } });

function page(conversation, bridge = async () => ({})) {
  const mail = [];
  const f = load([
    "store",
    "deliverTimer",
    "listenTimers",
    "checkTimer",
    "releaseBackground",
    "reconcileTimers",
    `install: (onBridge, onMail) => {
      bootstrap.store = { root: "A" };
      storeBridge = onBridge;
      mailReport = onMail;
      markDirty = saveStore = refreshSteps = renderClepsydra = () => {};
    }`,
    `installDisk: disk => {
      claimTurn = async () => true;
      chatsOnline = () => true;
      followConversations = async () => ({ items: [{ id: disk.id, savedAt: 1, conversation: disk }] });
    }`
  ]);
  f.store.conversations = [conversation];
  f.install(bridge, (_c, item) => mail.push(item));
  return { ...f, mail };
}

test("备份里的旧 t1 仍在当前路上，换下的新 t1 不得借它叫醒", () => {
  const old = step("backup", "missing"),
    conversation = chat(old),
    { deliverTimer, mail } = page(conversation);
  conversation.forks.push({ messages: chat(step("new", "stopped")).messages });
  deliverTimer(fired("new", when + 60000));
  assert.deepEqual(mail, []);
  assert.deepEqual(old.timer, { id: "t1", state: "missing", due: when });
});

test("同号约共存时，周期下一回只更新回执所指的那一步", () => {
  const live = step("live"),
    old = step("backup", "missing"),
    { deliverTimer, mail } = page(chat(live, old));
  deliverTimer(fired(live.id, when + 60000));
  assert.equal(mail[0]?.relay.step, live.id);
  assert.equal(live.timer.due, when + 60000);
  assert.equal(old.timer.due, when);
});

test("认领后以实际交付和定向读回的步骤判断旧回报能否确认", async () => {
  const conversation = chat(step("backup", "missing")),
    offered = fired("backup"),
    taken = fired("switched-away"),
    acks = [],
    observed = Promise.withResolvers();
  let waits = 0;
  const f = page(conversation, async (route, body) => {
    if (route.endsWith("/wait")) {
      if (++waits === 1) return { fired: [offered] };
      observed.resolve();
      return new Promise(() => {});
    }
    if (route.endsWith("/take")) return { fired: [taken] };
    if (route.endsWith("/ack")) {
      acks.push(...body.ids);
      return { acknowledged: body.ids };
    }
    throw Error(`未预期的路由 ${route}`);
  });
  f.installDisk(structuredClone(conversation));
  void f.listenTimers();
  await observed.promise;
  assert.deepEqual(acks, [taken.id]);
  assert.deepEqual(f.mail, []);
});

function withBook(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yan-timer-identity-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const { routes } = createTimers({ home: () => home, known: () => true, route: fn => fn, start: false });
  return async (route, body) => routes[`POST ${route}`](body);
}

test("收起旧答只撤那一步的约，即使同对话的新约复用了 t1", async t => {
  const bridge = withBook(t),
    old = step("backup"),
    live = step("live"),
    c = chat(old, live),
    { releaseBackground } = page(c, bridge);
  await bridge("/api/timer/set", { to: c.id, step: live.id, due: when });
  releaseBackground(c, chat(old).messages);
  assert.deepEqual(
    (await bridge("/api/timer/list", {})).timers.map(timer => timer.step),
    [live.id]
  );
  releaseBackground(c, chat(live).messages);
  assert.deepEqual((await bridge("/api/timer/list", {})).timers, []);
});

test("显式取消仍按短号向桥接操作，本地只改桥接回执所指的步骤", async t => {
  const bridge = withBook(t),
    live = step("live"),
    old = step("backup"),
    c = chat(live, old),
    { checkTimer } = page(c, bridge);
  await bridge("/api/timer/set", { to: c.id, step: live.id, due: when });
  assert.equal((await checkTimer({}, "t1", true, c)).display, "已取消");
  assert.equal(live.timer.state, "stopped");
  assert.equal(old.timer.state, "waiting");
  assert.equal((await checkTimer({}, "t1", true, c)).display, "不在等");
  assert.equal(old.timer.state, "waiting", "没回身份的响应不能把旧签改成已叫过");
});

test("无步骤的老约只有在记录不相争时才兼容投递", () => {
  const old = step("backup", "missing"),
    live = step("live"),
    c = chat(live),
    { deliverTimer, mail } = page(c);
  c.forks.push({ messages: chat(old).messages });
  deliverTimer(fired());
  assert.deepEqual(mail, [], "别因仅剩当前版本的一个候就把无身份的回报递上");
  c.forks = [];
  deliverTimer(fired());
  assert.equal(mail[0]?.relay.step, live.id, "无冲突的老约照递");
  assert.equal(live.timer.state, "done");
});

test("开页对无步骤的老约，不把下一回时刻写到发约时间不同的同号步骤", async () => {
  const old = step("backup"),
    c = chat(old),
    { reconcileTimers } = page(c, async () => ({ timers: [{ id: "t1", to: c.id, due: when + 60000, created: 2 }], seq: 1 }));
  old.timer.created = 1;
  await reconcileTimers();
  assert.equal(old.timer.due, when);
  assert.equal(old.timer.state, "missing");
});

async function serveBook(t, timers) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yan-timer-identity-"));
  fs.writeFileSync(path.join(home, "约.json"), JSON.stringify({ seq: 10, timers }));
  const { routes } = createTimers({ home: () => home, known: () => true });
  const server = http.createServer((req, res) => routes[`POST ${req.url}`](req, res)).listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(home, { recursive: true, force: true });
  });
  await once(server, "listening");
  return async (route, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, {
      method: "POST",
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000)
    });
    assert.equal(response.status, 200);
    return response.json();
  };
}

const oldTimer = (fields = {}) => ({ id: "t1", to: "chat", note: "旧约", due: when, every: 60000, created: 1, ...fields });

test("真实到点并认领的无步骤约带发约时间，不借同号旧步骤叫醒", async t => {
  const timer = oldTimer({ due: Date.now() - 1, every: undefined }),
    post = await serveBook(t, [timer]),
    {
      fired: [offered]
    } = await post("/api/timer/wait", {}),
    {
      fired: [taken]
    } = await post("/api/timer/take", { ids: [offered.id] });
  const reused = step("reused");
  reused.timer.created = timer.created + 1;
  const wrong = page(chat(reused));
  wrong.deliverTimer(taken);
  assert.equal(wrong.mail.length, 0, "同一短号不足以认领不同时间设下的约");
  assert.equal(reused.timer.state, "waiting");

  const original = step("original");
  original.timer.created = timer.created;
  const right = page(chat(original));
  right.deliverTimer(taken);
  assert.deepEqual([offered.timer.created, taken.timer.created], [timer.created, timer.created]);
  assert.equal(right.mail[0]?.relay.step, original.id);
  assert.equal(original.timer.state, "done");
});

test("换下旧答能自动撤掉无步骤周期约留下的下一回，不碰另一条约及已投递记录", async t => {
  const legacy = oldTimer({ step: "", due: Date.now() - 1 }),
    other = oldTimer({ id: "t2", note: "另一条" }),
    post = await serveBook(t, [legacy, other]),
    {
      fired: [offered]
    } = await post("/api/timer/wait", {});
  assert.ok(offered.timer.next > legacy.due);
  const retired = step("retired"),
    c = chat(retired);
  retired.timer.created = legacy.created;
  let requested;
  const { releaseBackground } = page(c, (route, body) => (requested = post(route, body)));
  releaseBackground(c, c.messages);
  assert.equal((await requested).found, true);
  assert.deepEqual((await post("/api/timer/list", {})).timers, [other]);
  assert.equal((await post("/api/timer/take", { ids: [offered.id] })).fired[0]?.id, offered.id);
});

test("自动撤约先认精确步骤；旧约须明确无步骤且对话、短号和发约时间都对得上", async t => {
  const legacy = oldTimer(),
    exact = oldTimer({ id: "t2", step: "retired" }),
    noCreated = oldTimer({ id: "t3", created: undefined }),
    stepped = oldTimer({ id: "t4", step: "other-step" }),
    malformed = oldTimer({ id: "t5", step: null }),
    duplicate = oldTimer({ id: "t6" }),
    post = await serveBook(t, [legacy, exact, noCreated, stepped, malformed, duplicate, { ...duplicate, note: "同一身份另有一条" }]),
    target = { to: legacy.to, step: exact.step, legacy: { id: legacy.id, created: legacy.created } },
    cancel = body => post("/api/timer/cancel", body);
  assert.equal((await cancel(target)).timer?.id, exact.id, "精确步骤优先于旧号");
  for (const body of [
    { ...target, to: "other-chat" },
    { ...target, step: undefined },
    { ...target, legacy: { ...target.legacy, created: legacy.created + 1 } },
    { ...target, legacy: { ...target.legacy, created: String(legacy.created) } },
    { ...target, legacy: { id: legacy.id } },
    { ...target, legacy: { ...target.legacy, id: noCreated.id } },
    { ...target, legacy: { ...target.legacy, id: stepped.id } },
    { ...target, legacy: { ...target.legacy, id: malformed.id } },
    { ...target, legacy: { ...target.legacy, id: duplicate.id } }
  ]) {
    assert.deepEqual(await cancel(body), { found: false }, JSON.stringify(body));
  }
  assert.equal((await cancel(target)).timer?.id, legacy.id, "缺字段与空字符串都是已知的无步骤格式");
  assert.deepEqual(await cancel(target), { found: false }, "自动撤约可重试");
  assert.equal((await cancel({ id: stepped.id, to: "other-chat" })).found, false);
  assert.equal((await cancel({ id: stepped.id, to: stepped.to })).timer?.id, stepped.id, "显式撤约照旧按对话与短号");
});
