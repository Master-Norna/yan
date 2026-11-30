import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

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

test("落盘后立即确认已投递的候，不等下一次长等返回；且不重复确认或跨根错删", async () => {
  const f = load([
    "listenTimers",
    "flushTimerAcks",
    "chatBases",
    "store",
    "bootstrap",
    "remoteBusy",
    `install: (onBridge, onDeliver) => {
      bootstrap.store = { root: "A" };
      chatsOnline = () => true;
      chatsLoaded = true;
      chatsSkipped = 0;
      claimTurn = async () => true;
      followConversations = async () => {};
      storeBridge = onBridge;
      deliverTimer = onDeliver;
    }`
  ]);
  const c = {
    id: "c1",
    messages: [{ id: "a1", role: "assistant", steps: [{ id: "s1", name: "set_timer", timer: { id: "t1", state: "waiting", due: 1 } }] }],
    forks: [],
    threads: []
  };
  f.store.conversations = [c];
  const acks = [];
  let waitCalls = 0,
    releaseWait;
  const item = { id: "f-immediate", to: "c1", timer: { id: "t1", step: "s1", note: "看一眼", due: 1, late: 0 } };
  f.install(
    async (route, body) => {
      if (route === "/api/timer/wait") {
        waitCalls += 1;
        if (waitCalls === 1) return { fired: [item] };
        return new Promise(resolve => {
          releaseWait = resolve;
        });
      }
      if (route === "/api/timer/take") return { fired: [item] };
      if (route === "/api/timer/ack") {
        acks.push(body.ids);
        return { acknowledged: body.ids };
      }
      return {};
    },
    () => {
      c.messages.push({
        id: "u2",
        role: "user",
        content: "到点",
        relay: [{ step: "s1", title: "看一眼", ok: true, kind: "timer", delivery: "f-immediate" }]
      });
    }
  );
  void f.listenTimers();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(waitCalls, 2, "已进入下一次长等");
  assert.deepEqual(acks, [], "尚未落盘前不确认");
  f.chatBases.set("c1", JSON.stringify(c));
  await Promise.all([f.flushTimerAcks("c1"), f.flushTimerAcks("c1")]);
  assert.deepEqual(acks, [["f-immediate"]], "落盘即刻确认且不并发重复确认");
  releaseWait({ fired: [] });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(acks, [["f-immediate"]], "长等返回后不再重复确认");
});

test("无关对话读入跳过时，已载入对话里已取消或已换下的候仍应确认，未载入对话则保留", async () => {
  const f = load([
    "listenTimers",
    "store",
    "bootstrap",
    `install: onBridge => {
      bootstrap.store = { root: "A" };
      chatsOnline = () => true;
      chatsLoaded = true;
      chatsSkipped = 1;
      claimTurn = async () => true;
      followConversations = async () => {};
      syncChatsWithDisk = async () => {};
      storeBridge = onBridge;
    }`
  ]);
  f.store.conversations = [
    {
      id: "c1",
      messages: [{ id: "a1", role: "assistant", steps: [{ id: "s1", name: "set_timer", timer: { id: "t1", state: "stopped", due: 1 } }] }],
      forks: [],
      threads: []
    }
  ];
  const acks = [];
  let waitCalls = 0;
  const stoppedItem = { id: "f-stopped", to: "c1", timer: { id: "t1", step: "s1", note: "已撤", due: 1, late: 0 } };
  const missingChatItem = { id: "f-missing", to: "c-unknown", timer: { id: "t2", step: "s2", note: "未载入", due: 1, late: 0 } };
  f.install(async (route, body) => {
    if (route === "/api/timer/wait") {
      waitCalls += 1;
      if (waitCalls === 1) return { fired: [stoppedItem, missingChatItem] };
      return new Promise(() => {});
    }
    if (route === "/api/timer/take") return { fired: body.ids.map(id => (id === "f-stopped" ? stoppedItem : missingChatItem)) };
    if (route === "/api/timer/ack") {
      acks.push(...body.ids);
      return { acknowledged: body.ids };
    }
    return {};
  });
  void f.listenTimers();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(acks, ["f-stopped"]);
});

test("重连检查发现页面脚本已更新时只提示刷新，不替换 bootstrap.store 引用", async t => {
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  const f = load([
    "connectBridge",
    "checkBridgeReconnect",
    "bootstrap",
    `install: (onFetch, onToast) => {
      globalThis.fetch = onFetch;
      toast = onToast;
    }`
  ]);
  const toasts = [];
  let payload = { version: "1.4.12", stale: false, bundle: "v1", store: { root: "A" } };
  f.install(
    async () => ({
      ok: true,
      headers: { get: () => "application/json" },
      json: async () => payload
    }),
    message => toasts.push(message)
  );
  assert.equal(await f.connectBridge(), true);
  const initialStore = f.bootstrap.store;
  payload = { version: "1.4.12", stale: false, bundle: "v2", store: { root: "A" } };
  await f.checkBridgeReconnect();
  assert.equal(f.bootstrap.store, initialStore);
  assert.deepEqual(toasts, ["页面脚本已更新，请刷新页面"]);
});
