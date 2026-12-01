import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { load } from "./harness.mjs";

const createChats = createRequire(import.meta.url)("../../server/chats.js");

test("候只凭已递上的投递号确认，不把待寄和暂存当成已递", () => {
  const f = load(["timerReportSeen", "timerReportSaved", "chatBases"]);
  const relay = { step: "s", title: "候", ok: true, kind: "timer", delivery: "f-one" };
  const note = { name: "relay_note", status: "running", relay };
  const c = { id: "c", messages: [{ role: "assistant", steps: [note] }], forks: [], threads: [] };
  c.heldReports = [{ report: "回报", relay }];
  assert.equal(f.timerReportSeen(c, "f-one"), false);
  assert.equal(f.timerReportSeen(c, "f-one", true), true);
  f.chatBases.set("c", JSON.stringify(c));
  assert.equal(f.timerReportSaved("c", "f-one"), false);
  note.status = "done";
  assert.equal(f.timerReportSaved("c", "f-one"), false, "只改内存不能确认");
  f.chatBases.set("c", JSON.stringify(c));
  assert.equal(f.timerReportSaved("c", "f-one"), true);
  assert.equal(f.timerReportSaved("c", "f-two"), false, "周期的下一回不是同一次");
});

function timerCase(id, state = "waiting") {
  const step = { id: `s-${id}`, name: "set_timer", timer: { id: `t-${id}`, state, due: 1 } };
  return {
    item: { id: `f-${id}`, to: `c-${id}`, timer: { id: step.timer.id, step: step.id, note: "到点", due: 1, late: 0 } },
    conversation: { id: `c-${id}`, messages: [{ id: `a-${id}`, role: "assistant", steps: [step] }], forks: [], threads: [] }
  };
}

function timerPage({ loadChat, syncChats = async () => {}, chats = "A/chats", ack = async (_root, ids) => ({ acknowledged: ids }) } = {}) {
  const waits = [],
    takes = [],
    deliveries = [],
    acks = [];
  const f = load([
    "listenTimers",
    "flushTimerAcks",
    "followConversations",
    "syncChatsWithDisk",
    "chatBases",
    "store",
    "bootstrap",
    "resetChatLeases",
    `install: (onBridge, onDeliver, onSync, chats) => {
      bootstrap.store = { root: "A" };
      bootstrap.work = { chats };
      chatsLoaded = true;
      chatsSkipped = 1;
      if (onSync) syncChatsWithDisk = onSync;
      bridge = onBridge;
      // 旧根等待失效走断线退避；测试只让出一个微任务，不等墙钟五秒。
      const later = setTimeout;
      setTimeout = (fn, ms, ...args) => ms === 5000 ? queueMicrotask(() => fn(...args)) : later(fn, ms, ...args);
      deliverTimer = onDeliver;
      renderHeader = renderHistory = renderClepsydra = rewatchBackground = () => {};
    }`
  ]);
  const waiting = async index => {
    // 桥接桩的回执全走微任务；到 setImmediate 时，上次长等交来的回报已处理完。
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(waits[index], `长等 ${index + 1} 已发出`);
    return waits[index];
  };
  f.install(
    async (route, body) => {
      const { ids, root } = body;
      if (route === "/api/chats/lease") return { busy: [] };
      if (route === "/api/chats/load") return loadChat ? loadChat(ids, body) : { items: [], skipped: 0 };
      if (route === "/api/timer/wait") {
        const wait = Promise.withResolvers();
        waits.push({ ...wait, skip: body.skip });
        return wait.promise;
      }
      if (route === "/api/timer/take") {
        takes.push(...body.ids);
        return { fired: body.ids.map(id => offered.get(id)).filter(Boolean) };
      }
      if (route === "/api/timer/ack") {
        acks.push([root, ...body.ids]);
        return ack(root, body.ids);
      }
      throw Error(`未预期的路由 ${route}`);
    },
    ({ id, to, timer }) => {
      deliveries.push(id);
      f.store.conversations
        .find(c => c.id === to)
        .messages.push({
          id: `u-${id}`,
          role: "user",
          content: "到点",
          relay: [{ step: timer.step, title: "到点", ok: true, kind: "timer", delivery: id }]
        });
    },
    syncChats,
    chats
  );
  const offered = new Map();
  const fire = (wait, ...items) => {
    for (const item of items) offered.set(item.id, item);
    wait.resolve({ fired: items });
  };
  const save = id => f.chatBases.set(id, JSON.stringify(f.store.conversations.find(c => c.id === id)));
  return { f, waiting, fire, takes, deliveries, acks, save };
}

const record = (conversation, savedAt = 1) => ({ id: conversation.id, conversation, savedAt });

test("目标读失败不认领也不确认；读回真本后投递，落盘才确认", async () => {
  const live = timerCase("live"),
    stopped = timerCase("stopped", "stopped"),
    replaced = timerCase("replaced"),
    unknown = timerCase("unknown");
  replaced.conversation.messages[0].steps = [];
  let readable = false;
  const { f, waiting, fire, takes, deliveries, acks, save } = timerPage({
    loadChat: ids => ({
      items: [live, stopped, replaced]
        .filter(({ item }) => ids.includes(item.to) && (item !== live.item || readable))
        .map(({ conversation }) => record(conversation)),
      skipped: ids.includes(live.item.to) && !readable ? 1 : 0
    })
  });
  const stale = structuredClone(live.conversation);
  stale.messages[0].steps = [];
  f.store.conversations = [stale, structuredClone(stopped.conversation), structuredClone(replaced.conversation)];
  void f.listenTimers();
  fire(await waiting(0), live.item, stopped.item, replaced.item, unknown.item);
  const next = await waiting(1);
  assert.deepEqual(
    acks,
    [
      ["A", stopped.item.id],
      ["A", replaced.item.id]
    ],
    "只确认有目标正本佐证的两回，不认内存旧本或全量未读齐的缺项"
  );
  assert.ok(!takes.includes(live.item.id), "先把读不出的候留给其他页面");
  assert.deepEqual(deliveries, []);
  assert.ok(next.skip.includes(live.item.id), "读失败后走原有长等退避");
  next.resolve({ fired: [] });
  readable = true;
  fire(await waiting(2), live.item);
  await waiting(3);
  assert.deepEqual(deliveries, [live.item.id]);
  assert.equal(acks.length, 2, "只投递到页面，还不能确认");
  save(live.item.to);
  await f.flushTimerAcks(live.item.to);
  assert.deepEqual(acks.at(-1), ["A", live.item.id]);
});

test("实盘目标读坏不确认；无关文件读坏不挡撤约，原件恢复后仍能投递并读盘确认", async t => {
  const chats = fs.mkdtempSync(path.join(os.tmpdir(), "yan-timer-ack-"));
  t.after(() => fs.rmSync(chats, { recursive: true, force: true }));
  // 只省 HTTP 传输；用桥接原本的 load/save 路由，让坏文件真的触发 skipped。
  const { routes } = createChats({ chatsHome: () => chats, route: handler => handler });
  const post = async (action, body) => {
    let status, data;
    const result = await routes[`POST /api/chats/${action}`](
      { root: chats, ...body },
      {},
      {
        writeHead: value => (status = value),
        end: text => (data = JSON.parse(text))
      }
    );
    if (result !== undefined) return result;
    assert.equal(status, 200, JSON.stringify(data));
    return data;
  };
  const live = timerCase("disk-live"),
    stopped = timerCase("disk-stopped", "stopped"),
    unrelated = timerCase("disk-other"),
    stale = structuredClone(live.conversation),
    savedAt = Date.now() - 3000;
  stale.messages[0].steps = [];
  const { file: liveFile } = await post("save", { conversation: stale, savedAt });
  await post("save", { conversation: stopped.conversation, savedAt });
  const { file: otherFile } = await post("save", { conversation: unrelated.conversation, savedAt });
  fs.writeFileSync(path.join(chats, otherFile), "{");
  const { f, waiting, fire, takes, deliveries, acks } = timerPage({
    chats,
    syncChats: null,
    loadChat: (_ids, body) => post("load", body)
  });
  await f.syncChatsWithDisk();
  assert.equal((await post("load", {})).skipped, 1);
  assert.deepEqual(f.store.conversations.find(c => c.id === stale.id).messages[0].steps, []);

  await post("save", { conversation: live.conversation, savedAt: savedAt + 1000 });
  const target = path.join(chats, liveFile),
    original = fs.readFileSync(target);
  fs.writeFileSync(target, "{");
  assert.equal((await post("load", { ids: [live.item.to] })).skipped, 1);
  assert.equal((await post("load", { ids: [stopped.item.to] })).skipped, 0);
  void f.listenTimers();
  fire(await waiting(0), live.item, stopped.item);
  const retry = await waiting(1);
  assert.deepEqual(acks, [["A", stopped.item.id]], "只有正本确知已撤的可确认");
  assert.deepEqual(takes, [stopped.item.id]);
  assert.ok(retry.skip.includes(live.item.id));

  fs.writeFileSync(target, original);
  assert.equal((await post("load", {})).skipped, 1, "无关坏文件一直在场");
  retry.resolve({ fired: [] });
  fire(await waiting(2), live.item);
  await waiting(3);
  assert.deepEqual(deliveries, [live.item.id]);
  assert.equal(acks.length, 1, "内存中的回报未确认");
  const delivered = f.store.conversations.find(c => c.id === live.item.to);
  await post("save", { conversation: delivered, savedAt: savedAt + 2000 });
  await f.followConversations([delivered.id], []);
  assert.deepEqual(
    acks,
    [
      ["A", stopped.item.id],
      ["A", live.item.id]
    ],
    "读回真正落盘的回报才确认"
  );
});

test("并发落盘确认：慢的一趟恢复时不重发快的一趟已确认的回报", async () => {
  const one = timerCase("one"),
    two = timerCase("two"),
    started = Promise.withResolvers(),
    release = Promise.withResolvers();
  const { f, waiting, fire, acks, save } = timerPage({
    ack: async (_root, ids) => {
      if (ids.includes(one.item.id)) {
        started.resolve();
        await release.promise;
      }
      return { acknowledged: ids };
    }
  });
  f.store.conversations = [one.conversation, two.conversation];
  void f.listenTimers();
  fire(await waiting(0), one.item, two.item);
  const next = await waiting(1);
  assert.deepEqual(acks, []);
  save(one.item.to);
  save(two.item.to);
  const slow = f.flushTimerAcks();
  await started.promise;
  await f.flushTimerAcks();
  release.resolve();
  await slow;
  assert.deepEqual(acks, [
    ["A", one.item.id],
    ["A", two.item.id]
  ]);
  next.resolve({ fired: [] });
  await waiting(2);
  assert.equal(acks.length, 2, "长等返回后也不再确认");
});

test("换根时旧根确认迟到，不清除新根同投递号的在途确认", async () => {
  const { item, conversation } = timerCase("copied"),
    started = { A: Promise.withResolvers(), B: Promise.withResolvers() },
    release = { A: Promise.withResolvers(), B: Promise.withResolvers() };
  const { f, waiting, fire, acks, save } = timerPage({
    ack: async (root, ids) => {
      started[root].resolve();
      await release[root].promise;
      return { acknowledged: ids };
    }
  });
  f.store.conversations = [structuredClone(conversation)];
  void f.listenTimers();
  fire(await waiting(0), item);
  const oldWait = await waiting(1);
  save(item.to);
  const old = f.flushTimerAcks();
  await started.A.promise;

  f.bootstrap.store = { root: "B" };
  f.bootstrap.work = { chats: "B/chats" };
  f.resetChatLeases();
  f.chatBases.clear();
  f.store.conversations = [structuredClone(conversation)];
  oldWait.resolve({ fired: [] });
  fire(await waiting(2), { ...item });
  const newWait = await waiting(3);
  save(item.to);
  const current = f.flushTimerAcks();
  await started.B.promise;
  assert.deepEqual(acks, [
    ["A", item.id],
    ["B", item.id]
  ]);

  release.A.resolve();
  await old;
  newWait.resolve({ fired: [] });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(
      acks,
      [
        ["A", item.id],
        ["B", item.id]
      ],
      "监听器没有给新根重复发确认"
    );
    const next = await waiting(4);
    assert.ok(next.skip.includes(item.id), "旧根回执并未删除新根待确认项");
  } finally {
    release.B.resolve();
    await current;
  }
  await f.flushTimerAcks();
  assert.equal(acks.length, 2);
});

for (const initialBundle of ["v1", undefined]) {
  test(`总线掉线后重连：${initialBundle ? "已有指纹则提示刷新" : "旧桥未交指纹时不提示，仍同步"}，不替换存储根引用`, async t => {
    const realFetch = globalThis.fetch,
      realEventSource = globalThis.EventSource;
    t.after(() => {
      globalThis.fetch = realFetch;
      if (realEventSource) globalThis.EventSource = realEventSource;
      else delete globalThis.EventSource;
    });
    globalThis.EventSource = class {};
    const f = load([
      "connectBridge",
      "busConnect",
      "bootstrap",
      "source: () => busSource",
      `install: (onFetch, onToast, onResync) => {
        globalThis.fetch = onFetch;
        toast = onToast;
        resyncWithDisk = onResync;
      }`
    ]);
    const toasts = [];
    let calls = 0,
      syncs = 0,
      payload = { version: "1.4.12", stale: false, ...(initialBundle ? { bundle: initialBundle } : {}), store: { root: "A" } };
    f.install(
      async () => {
        calls++;
        return { ok: true, headers: { get: () => "application/json" }, json: async () => payload };
      },
      message => toasts.push(message),
      () => syncs++
    );
    assert.equal(await f.connectBridge(), true);
    const initialStore = f.bootstrap.store;
    f.busConnect();
    const source = f.source();
    source.onopen();
    assert.equal(calls, 1, "首次接通不另探引导");
    assert.equal(syncs, 0);
    payload = { version: "1.4.12", stale: false, bundle: "v2", store: { root: "A" } };
    source.onerror();
    source.onopen();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 2);
    assert.equal(syncs, 1);
    assert.equal(f.bootstrap.store, initialStore);
    assert.deepEqual(toasts, initialBundle ? ["页面脚本已更新，请刷新页面"] : []);
  });
}
