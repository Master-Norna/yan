import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("旁注草稿归属同一对话的同一条注，换根不沿用", () => {
  const a = { id: "a", threads: [{ id: "1" }, { id: "2" }] },
    b = { id: "b", threads: [{ id: "1" }] },
    input = { value: "", style: {}, scrollHeight: 40 };
  const f = load([
    "switchSideDraft",
    "recordInput: text => { document.querySelector('#sideInput').value = text; storeSideDraft(sideDraftAt, text); }",
    "setup: (chats, input) => { globalThis.__origQuery ||= document.querySelector; store.conversations = chats; document.querySelector = id => (id === '#sideInput' ? input : globalThis.__origQuery(id)); grow = () => {}; }",
    "restore: () => { document.querySelector = globalThis.__origQuery; }",
    // 换根时页面把 store.drafts 换成新根那一份（见 01-store/90-open.js），旁注草稿不沿用
    "move: () => { bootstrap.store = { root: 'b' }; store.drafts = {}; }"
  ]);
  f.setup([a, b], input);
  f.switchSideDraft(a, a.threads[0]);
  f.recordInput("第一条");
  f.switchSideDraft(a, a.threads[0]);
  assert.equal(input.value, "第一条");
  f.switchSideDraft(a, a.threads[1]);
  assert.equal(input.value, "");
  f.recordInput("第二条");
  f.switchSideDraft(b, b.threads[0]);
  assert.equal(input.value, "");
  f.switchSideDraft(a, a.threads[0]);
  assert.equal(input.value, "第一条");
  f.switchSideDraft(null, null);
  f.switchSideDraft(a, a.threads[1]);
  assert.equal(input.value, "第二条");
  f.move();
  f.switchSideDraft(a, a.threads[0]);
  assert.equal(input.value, "");
  f.restore();
});

test("复制迁移后，未收起的旁注可以继续写稿", async () => {
  const c = { id: "a", messages: [], threads: [{ id: "1", messages: [] }] },
    input = new EventTarget(),
    key = "thread:a:1";
  const f = load([
    "switchStoreRoot",
    "switchSideDraft",
    "store",
    "document",
    `setup: (c, input) => {
      bootstrap.store = { root: 'A' };
      store.conversations = [c];
      const query = document.querySelector;
      document.querySelector = selector => selector === '#sideInput' ? input : query(selector);
      grow = renderSideSend = saveStoreSoon = saveConfigNow = rewatchBackground = () => {};
      keepChatSpills = copyAttachmentSpills = syncChatsWithDisk = refreshSkills = reconcileTimers = async () => {};
      setupSidePanel();
    }`
  ]);
  const query = f.document.querySelector;
  try {
    f.setup(c, input);
    f.switchSideDraft(c, c.threads[0]);
    input.value = "迁移前写的";
    input.dispatchEvent(new Event("input"));
    assert.equal(f.store.drafts[key]?.text, "迁移前写的");

    await f.switchStoreRoot({ root: "B", chats: "B/chats", archive: "B/archive", files: "B/files", adopted: false });
    assert.equal(input.value, "迁移前写的");
    input.value += "，迁移后续写";
    input.dispatchEvent(new Event("input"));
    f.switchSideDraft(null, null);
    f.switchSideDraft(c, c.threads[0]);
    assert.equal(input.value, "迁移前写的，迁移后续写");
  } finally {
    f.document.querySelector = query;
  }
});

for (const [change, sent, field, draft] of [
  ["别页换稿", [], "别页新稿", "别页新稿"],
  ["收起旁注后同步换稿再重开", [], "别页新稿", "别页新稿"],
  ["同步同文", ["原稿"], "", undefined],
  ["同条旁注重画", ["原稿"], "", undefined],
  ["本页续写", ["原稿续写"], "", undefined],
  ["本页清空", [], "", undefined],
  ["收起旁注", [], "", "原稿"]
]) {
  test(`旁注认领等回执时：${change}`, async () => {
    const input = Object.assign(new EventTarget(), { value: "", style: {}, scrollHeight: 44, focus() {} }),
      key = "thread:c:t",
      leases = [],
      streams = [];
    let allow, arrived;
    const reply = new Promise(resolve => (allow = resolve)),
      claimed = new Promise(resolve => (arrived = resolve));
    const f = load([
      "sendSide",
      "openSidePanel",
      "closeSidePanel",
      "renderSidePanel",
      "sidePanelOpen",
      "adoptConfig",
      "metaOf",
      "syncLeases",
      "document",
      `setup: (input, request, streams) => {
        const thread = { id: 't', anchor: { messageId: 'a' }, messages: [] };
        const c = { id: 'c', workdir: 'E:/work', messages: [{id: 'a'}], threads: [thread] };
        currentId = c.id;
        store.conversations = [c];
        bootstrap.store = sideDraftScope = { root: 'test' };
        bootstrap.work = { chats: 'test/chats' };
        const query = document.querySelector;
        const classes = new Set(['hidden']);
        const panel = Object.assign(query('#sidePanel'), { classList: {
          contains: name => classes.has(name),
          add: (...names) => names.forEach(name => classes.add(name)),
          remove: (...names) => names.forEach(name => classes.delete(name))
        } });
        const anchor = Object.assign(query('#sideAnchor'), { firstElementChild: {} });
        const nodes = { '#sideInput': input, '#sidePanel': panel, '#sideAnchor': anchor };
        document.querySelector = selector => nodes[selector] || query(selector);
        bridge = request;
        activeProfile = () => ({ id: 'p', name: '测试模型' });
        quotaBlocked = () => false;
        saveStoreSoon = saveStore = applyAppearance = refreshTrailAppearance = renderHeader = renderHistory = renderQuota = renderSettings = () => {};
        syncNodes = () => ({ added: [] });
        streamSideReply = (c, thread) => streams.push(thread.messages.at(-2).content);
        setupSidePanel();
        openSidePanel(thread.id);
        return thread;
      }`
    ]);
    const query = f.document.querySelector;
    try {
      const thread = f.setup(
        input,
        (path, body) => {
          assert.equal(path, "/api/chats/lease");
          leases.push(body);
          if (!body.claim) return Promise.resolve({ busy: [] });
          arrived();
          return reply;
        },
        streams
      );
      const type = value => {
        input.value = value;
        input.dispatchEvent(new Event("input"));
      };
      type("原稿");
      const sending = f.sendSide();
      await claimed;
      assert.deepEqual(leases[0].ids, ["c"]);
      const reopen = change === "收起旁注后同步换稿再重开";
      if (reopen || change === "收起旁注") {
        f.closeSidePanel();
        assert.equal(f.sidePanelOpen(), false);
      }
      if (reopen || change === "别页换稿" || change === "同步同文") {
        const config = structuredClone(f.metaOf());
        config.drafts[key].text = change === "同步同文" ? "原稿" : "别页新稿";
        f.adoptConfig(config, Date.now());
        if (reopen) {
          assert.equal(f.metaOf().drafts[key]?.text, "别页新稿", "收起时配置已采用新稿");
          assert.equal(input.value, "", "收起时不把稿投到输入框");
          f.openSidePanel(thread.id);
          assert.equal(f.sidePanelOpen(), true);
        }
        assert.equal(input.value, config.drafts[key].text, "眼前的输入框已载入配置里的草稿");
      } else if (change === "同条旁注重画") f.renderSidePanel();
      else if (change === "本页清空" || change === "本页续写") type(change === "本页清空" ? "" : "原稿续写");
      allow({ busy: [] });
      await sending;
      assert.deepEqual(
        thread.messages.filter(m => m.role === "user").map(m => m.content),
        sent,
        "只寄出本页确认的稿"
      );
      assert.deepEqual(streams, sent);
      assert.equal(input.value, field);
      assert.equal(f.metaOf().drafts[key]?.text, draft);
      if (!sent.length) {
        await f.syncLeases();
        assert.deepEqual(leases.at(-1).ids, [], "空认领在下次心跳松手");
        assert.deepEqual(leases.at(-1).scopes, {});
      }
    } finally {
      f.closeSidePanel();
      f.document.querySelector = query;
    }
  });
}

test("旁注草稿落在配置里，写了没寄出、刷新后还回来", () => {
  const input = { value: "", style: {}, scrollHeight: 40 },
    chats = () => [{ id: "a", threads: [{ id: "1" }] }];
  const setup = [
    "switchSideDraft",
    "recordInput: text => { document.querySelector('#sideInput').value = text; storeSideDraft(sideDraftAt, text); }",
    "store",
    "setup: (chats, input) => { globalThis.__origQuery ||= document.querySelector; store.conversations = chats; document.querySelector = id => (id === '#sideInput' ? input : globalThis.__origQuery(id)); grow = () => {}; }",
    "restore: () => { document.querySelector = globalThis.__origQuery; }"
  ];
  const f = load(setup);
  f.setup(chats(), input);
  f.switchSideDraft(chats()[0], chats()[0].threads[0]);
  f.recordInput("写到一半的旁注");
  f.switchSideDraft(chats()[0], null); // 收起面板只是切换视图：草稿已在配置里
  assert.equal(f.store.drafts["thread:a:1"]?.text, "写到一半的旁注");
  const saved = structuredClone(f.store.drafts);
  f.restore();
  // 刷新：新的页面闭包，从配置里带回同一本草稿
  const g = load(setup);
  const input2 = { value: "", style: {}, scrollHeight: 40 };
  g.setup(chats(), input2);
  g.store.drafts = structuredClone(saved);
  g.switchSideDraft(g.store.conversations[0], g.store.conversations[0].threads[0]);
  assert.equal(input2.value, "写到一半的旁注");
  g.restore();
});

test("删除对话时，这一段里的旁注草稿一并清掉；已不在的对话或旁注不再写回", () => {
  const f = load(["clearDraft", "storeSideDraft", "store"]);
  f.store.drafts = {
    A: { text: "正文" },
    "thread:A:1": { text: "旁注一" },
    "thread:A:2": { text: "旁注二" },
    "thread:B:1": { text: "别的对话" }
  };
  f.clearDraft("A");
  assert.deepEqual(Object.keys(f.store.drafts), ["thread:B:1"]);
  f.store.conversations = [{ id: "B", threads: [{ id: "1" }] }];
  f.storeSideDraft("thread:B:1", "改过");
  f.storeSideDraft("thread:B:9", "孤键");
  f.storeSideDraft("thread:C:1", "整段对话都没了");
  assert.equal(f.store.drafts["thread:B:1"].text, "改过");
  assert.ok(!f.store.drafts["thread:B:9"] && !f.store.drafts["thread:C:1"]);
});
