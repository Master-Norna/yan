// 报告 06：等着开工的工夫，别页把这一稿换成了另一份（abc → abc next）。寄出时按前缀相减会只剩 next，
// 一删了之更是整个抹掉。按稿的修订认出「这是人家新写的一份」，整份留着。
// 修订按每一个键各自记：换过对话、寄出的还是先前那一键时也认得出；同步采用过来的那份不算外来的。
import test from "node:test";
import assert from "node:assert/strict";
import { load, newLocks } from "./harness.mjs";

const f = load([
  "takeComposer",
  "restoreDraft",
  "useComposer: input => { const previous = document.querySelector; document.querySelector = () => input; renderAttachments = renderQuote = () => {}; return () => { document.querySelector = previous; }; }",
  "settleComposerDraft",
  "draftKey",
  "draftReplaced",
  "markDraftSynced",
  "noteDraftRevision",
  "syncMainDraftInput",
  "store"
]);
const snapshot = content => ({ content, attachments: [], quote: null });
const local = text => ({ text, attachments: [], quote: null });
const put = (key, text, at) => ((f.store.drafts ||= {})[key] = { text, attachments: [], quote: null, updatedAt: at });

test("别页换过这一稿：寄出后存储里整份还在", () => {
  const key = f.draftKey();
  f.store.drafts = {};
  f.markDraftSynced({ value: "abc" }); // 本页写下 abc，记下那一版
  put(key, "abc next", 2); // 别页换成 abc next
  assert.equal(f.draftReplaced(key), true);
  const rest = f.settleComposerDraft(key, local("abc"), snapshot("abc"), true);
  assert.equal(f.store.drafts[key]?.text, "abc next");
  assert.equal(rest.text, "");
});

test("本页接着打的：寄出后只留新增的那一截", () => {
  const key = f.draftKey();
  f.store.drafts = {};
  f.markDraftSynced({ value: "abc" });
  put(key, "abcdef", 3);
  f.markDraftSynced({ value: "abcdef" }); // 本页自己写下的那一版
  assert.equal(f.draftReplaced(key), false);
  const rest = f.settleComposerDraft(key, local("abcdef"), snapshot("abc"), false);
  assert.equal(rest.text, "def");
  assert.equal(f.store.drafts[key]?.text, "def");
});

// 报告里点名的另一条：别页改过、本页同步采用了它，随后寄出——那一份已经成了本页的稿，寄完要清掉，
// 不能因为「曾经是外来的」就一直留在存储里
test("同步采用过别页那一份再寄出：稿跟着寄出清掉，不再残留", () => {
  const key = f.draftKey();
  f.store.drafts = {};
  f.markDraftSynced({ value: "abc" });
  put(key, "abc next", 2);
  // 配置同步把它换了进来（输入框也照着换了），随之记下这一版
  f.syncMainDraftInput();
  assert.equal(f.draftReplaced(key), false, "已经采用的就不是外来的了");
  const rest = f.settleComposerDraft(key, local("abc next"), snapshot("abc next"), false);
  assert.equal(rest.text, "");
  assert.equal(f.store.drafts[key], undefined, "寄出的那份不该留在存储里");
});

test("换过对话再寄先前那一键：仍认得出别页的改动", () => {
  f.store.drafts = {};
  put("chatA", "abc", 1);
  f.noteDraftRevision("chatA"); // 本页在 chatA 写下这一版
  put("chatA", "abc next", 2); // 另一页改了 chatA 那一份
  put("chatB", "别的稿", 5);
  f.noteDraftRevision("chatB"); // 用户切到 chatB，主输入框与那一份对齐
  assert.equal(f.draftReplaced("chatA"), true, "chatA 那一份仍是别页换过的");
  assert.equal(f.draftReplaced("chatB"), false, "眼下这一份是本页对齐过的");
});

test("keeps a locally typed unsent tail without overwriting the newer shared draft", t => {
  const key = f.draftKey();
  const input = { value: "abc", style: {} };
  f.store.drafts = {};
  put(key, "abc", 10);
  f.markDraftSynced(input);
  t.after(f.useComposer(input));
  input.value = "abcdef";
  put(key, "other tab", 11);
  assert.equal(f.draftReplaced(key), true);
  assert.equal(f.takeComposer(input, key, snapshot("abc")).content, "abc");
  assert.equal(input.value, "def");
  f.restoreDraft();
  f.syncMainDraftInput();
  assert.equal(input.value, "def");
  assert.equal(f.store.drafts[key].text, "other tab");
});

// 一个标签页的 sessionStorage 桩：同一份传给两次 load 就是同一个标签页
function newSession() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => void map.set(key, String(value)),
    removeItem: key => void map.delete(key)
  };
}
// 一份同源共用的 localStorage 桩：两个页签（复制标签页、同源的两页）共用同一份
function newStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => void map.set(key, String(value)),
    removeItem: key => void map.delete(key)
  };
}
// 一份页面闭包与它的输入框。session 是这一页所在标签页的 sessionStorage：传同一份即同一标签页刷新，不传即另开的页签。
// storage 是 localStorage 的桩（默认永远读不到东西）；events 传了就会收到 pagehide / pageshow 的监听
// 新闭包只带上存下来的 store.drafts（由用例塞进来）
function draftContext(session = newSession(), { storage, events, locks } = {}) {
  const input = { value: "", style: {} };
  const f = load(
    [
      "draftKey",
      "composerSnapshot",
      "takeComposer",
      "restoreDraft",
      "syncMainDraftInput",
      "persistDraft",
      "attachmentKeepIds",
      "tailDraft",
      "tailKey",
      "TAIL_DRAFT_PREFIX",
      "oldTailDraft",
      "takeOldTail",
      "setPreparing: value => { sendPreparing = value; }",
      "claimTabId",
      "adoptOrphanTails",
      "tabId: () => TAB_ID",
      "store",
      "useComposer: input => { const previous = document.querySelector; document.querySelector = () => input; renderAttachments = renderQuote = () => {}; return () => { document.querySelector = previous; }; }",
      "open: id => { currentId = id; restoreDraft(); }",
      "extras: () => ({ attachments: pendingAttachments, quote: pendingQuote })",
      "putExtras: (attachments, quote) => { pendingAttachments = attachments; pendingQuote = quote; }",
      "changeScope: () => { bootstrap.store = {}; }"
    ],
    { session, storage, events, locks }
  );
  return { f, input, session };
}
function composerFixture(t, options = {}) {
  const ctx = draftContext(newSession(), options);
  const { f, input } = ctx;
  const restore = f.useComposer(input);
  t.after(restore);
  f.store.drafts = {};
  const settle = (key, { attachments = [], quote = null } = {}) => {
    f.store.drafts[key] = { ...local("sent"), updatedAt: "before" };
    f.open(key);
    const sent = f.composerSnapshot(input);
    input.value = "sent " + key + " tail";
    f.putExtras(attachments, quote);
    f.store.drafts[key] = { ...local("other " + key), updatedAt: "after" };
    f.takeComposer(input, key, sent);
  };
  return { ...ctx, settle, restore };
}

test("两段对话各自留住没寄出的稿，续改和寄出都不动别页的稿", t => {
  const { f, input, settle } = composerFixture(t);
  settle("A");
  settle("B");
  f.open("A");
  assert.equal(input.value, "A tail");
  input.value += " edited";
  f.persistDraft();
  f.restoreDraft();
  assert.equal(input.value, "A tail edited");
  assert.equal(f.store.drafts.A.text, "other A");
  f.takeComposer(input);
  assert.equal(f.store.drafts.A.text, "other A");
  f.open("B");
  assert.equal(input.value, "B tail");
  // 复制迁移会换一个 bootstrap.store 对象、草稿随配置带走：续稿也在 store.drafts 里，跟着还在
  f.changeScope();
  f.restoreDraft();
  assert.equal(input.value, "B tail");
});

test("续稿与草稿同存 store.drafts：同一标签页刷新后眼前仍是自己的续稿", t => {
  const { f, settle, restore, session } = composerFixture(t);
  settle("A");
  // 存在 store.drafts 的 tail:<页签>:<键> 一格（页签是本页刷新不变的身份），与别页换过的那份共享草稿（键 A）各占一格
  assert.equal(f.store.drafts[f.tailKey("A")].text, "A tail");
  assert.equal(f.store.drafts.A.text, "other A");
  const persisted = JSON.parse(JSON.stringify(f.store.drafts));
  restore(); // 先撤下 document.querySelector 的替身，才能再载一份页面闭包
  const fresh = draftContext(session); // 同一个标签页刷新：同一份 sessionStorage、新闭包，只带配置里那份
  const restoreFresh = fresh.f.useComposer(fresh.input);
  try {
    fresh.f.store.drafts = persisted;
    fresh.f.open("A");
    assert.equal(fresh.input.value, "A tail");
    assert.equal(fresh.f.store.drafts.A.text, "other A");
  } finally {
    restoreFresh();
  }
});

test("另开的页签看到的是共享草稿；它再打一行只写共享草稿，不覆盖原页的续稿", t => {
  const a = composerFixture(t);
  a.settle("A"); // A 页签：寄出原文后补的 "A tail"；共享草稿被别页换成了 "other A"
  const tailAt = a.f.tailKey("A");
  const shared = a.f.store.drafts; // 同一份配置（store.drafts）
  a.restore(); // 先撤下 document.querySelector 的替身，才能再载一份页面闭包
  // B 页签：另开一个标签页（另一份 sessionStorage）、新闭包，只带配置里那份
  const b = draftContext();
  const restoreB = b.f.useComposer(b.input);
  t.after(restoreB);
  b.f.store.drafts = shared;
  assert.notEqual(b.f.tabId(), a.f.tabId());
  b.f.open("A");
  assert.equal(b.input.value, "other A", "B 页签看的是共享草稿，不是 A 页签的续稿");
  assert.equal(b.f.tailDraft("A"), undefined, "A 页签的续稿不算 B 页签的");
  b.input.value = "other A 再添一行";
  b.f.persistDraft();
  assert.equal(b.f.store.drafts.A.text, "other A 再添一行", "B 打的字写进共享草稿");
  assert.equal(b.f.store.drafts[tailAt].text, "A tail", "A 页签的续稿一字未动");
  restoreB();
  // A 页签刷新（同一个标签页、同一份 sessionStorage）后眼前仍是自己的续稿，共享草稿是 B 改的那份
  const fresh = draftContext(a.session);
  const restoreFresh = fresh.f.useComposer(fresh.input);
  t.after(restoreFresh);
  fresh.f.store.drafts = shared;
  fresh.f.open("A");
  assert.equal(fresh.input.value, "A tail");
  assert.equal(fresh.f.store.drafts.A.text, "other A 再添一行");
});

test("另开的页签寄出自己的共享草稿：原页的续稿留在盘上，不被一并清掉", t => {
  const a = composerFixture(t);
  a.settle("A");
  const tailAt = a.f.tailKey("A");
  const shared = a.f.store.drafts;
  a.restore();
  const b = draftContext();
  const restoreB = b.f.useComposer(b.input);
  t.after(restoreB);
  b.f.store.drafts = shared;
  b.f.open("A");
  const sent = b.f.composerSnapshot(b.input);
  assert.equal(sent.content, "other A", "B 页签寄出的是共享草稿");
  b.f.takeComposer(b.input, "A", sent);
  assert.equal(b.f.store.drafts.A, undefined, "共享草稿寄出后清掉");
  assert.equal(b.f.store.drafts[tailAt].text, "A tail", "A 页签的续稿没被顺手删掉");
});

test("接入别的存储根（那份的草稿整个换进来）：旧的续稿随 store.drafts 一起去掉", t => {
  const { f, input, settle } = composerFixture(t);
  settle("A");
  // 90-open.js 的 adopted 分支先 store.drafts = {}，再换成新根的草稿
  f.store.drafts = { A: { ...local("新根那一份"), updatedAt: 1 } };
  f.restoreDraft();
  assert.equal(input.value, "新根那一份");
});

test("重画与配置同步保留本页发送后新增的附件和引文", t => {
  const { f, settle } = composerFixture(t);
  settle("A", { attachments: [{ id: "after-send" }], quote: { text: "later quote" } });
  f.restoreDraft();
  f.syncMainDraftInput();
  assert.deepEqual(
    f.extras().attachments.map(file => file.id),
    ["after-send"]
  );
  assert.equal(f.extras().quote.text, "later quote");
  f.open("B");
  assert.equal(f.attachmentKeepIds().has("after-send"), true);
  assert.deepEqual(f.store.drafts.A.attachments, []);
});

test("本页未寄出的稿：补言放回、别处置入附件都落在它上面，不动共享草稿", () => {
  const f = load([
    "putSupplementsBack",
    "placeAttachment",
    "tailDraft",
    "putTailDraft",
    "store",
    "setup: () => { currentId = null; store.conversations = [{ id: 'A', messages: [] }]; store.drafts = {}; putTailDraft('A', { text: 'tail', attachments: [], quote: null }); }"
  ]);
  f.setup();
  f.putSupplementsBack({ id: "A" }, [{ content: "补言" }], { quiet: true });
  assert.equal(f.tailDraft("A").text, "tail\n\n补言");
  assert.equal(f.placeAttachment("A", { id: "x1", size: 1 }), true);
  assert.deepEqual(
    f.tailDraft("A").attachments.map(file => file.id),
    ["x1"]
  );
  assert.equal(f.store.drafts.A, undefined);
});

test("删对话把本页未寄出草稿里的附件也记入清理", () => {
  const f = load([
    "detachConversation",
    "tailDraft",
    "putTailDraft",
    "store",
    `setup: () => {
      bootstrap.store = { root: 'test' };
      bootstrap.work = { chats: 'test/chats', files: 'test/files' };
      currentId = null;
      store.conversations = [{ id: 'A', messages: [], updatedAt: 1, workdir: '', forks: [], threads: [] }];
      store.drafts = {};
      store.settings = {};
      putTailDraft('A', { text: 'tail', attachments: [{ id: 'local-only' }], quote: null });
    }`
  ]);
  f.setup();
  const [id, files] = f.detachConversation(f.store.conversations[0]);
  assert.equal(id, "A");
  assert.deepEqual(files, ["local-only"]);
  assert.equal(f.tailDraft("A"), undefined);
  assert.equal(f.store.drafts["tail:A"], undefined);
});

test("别处删掉这段对话时，本页未寄出的稿也一并忘掉", () => {
  const f = load([
    "forgetConversation",
    "tailDraft",
    "putTailDraft",
    "store",
    `setup: () => {
      bootstrap.store = { root: 'test' };
      bootstrap.work = { chats: 'test/chats', files: 'test/files' };
      store.drafts = { A: { text: 's', attachments: [], quote: null, updatedAt: 1 } };
      putTailDraft('A', { text: 'tail', attachments: [], quote: null });
    }`
  ]);
  f.setup();
  f.forgetConversation("A", 0);
  assert.equal(f.tailDraft("A"), undefined);
  assert.equal(f.store.drafts["tail:A"], undefined);
});

test("复制标签页把 sessionStorage 连同号一并带过来：原页还攥着锁，新页换号，不认也不改原页的续稿", async t => {
  const storage = newStorage(),
    locks = newLocks();
  const pageA = {};
  const a = composerFixture(t, { storage, locks: locks.forPage(pageA) });
  await a.f.claimTabId();
  a.settle("A");
  const tailAt = a.f.tailKey("A");
  a.restore();
  // 复制标签页：同一个 yan-tab 值被带到新页（同一份 sessionStorage）；原页还活着，锁还攥在它手里
  const pageB = {};
  const copied = draftContext(a.session, { storage, locks: locks.forPage(pageB) });
  const restoreB = copied.f.useComposer(copied.input);
  t.after(restoreB);
  assert.equal(copied.f.tabId(), a.f.tabId(), "启动时先沿用 sessionStorage 里的号");
  await copied.f.claimTabId();
  assert.notEqual(copied.f.tabId(), a.f.tabId(), "原页攥着锁，新页换了一个号");
  assert.equal(copied.session.getItem("yan-tab"), copied.f.tabId(), "新号记进这一页的 sessionStorage");
  copied.f.store.drafts = a.f.store.drafts;
  copied.f.open("A");
  assert.equal(copied.input.value, "other A", "新页看的是共享草稿，不是原页的续稿");
  assert.equal(copied.f.tailDraft("A"), undefined, "原页的续稿不算新页的");
  copied.input.value = "other A 新页再添一行";
  copied.f.persistDraft();
  assert.equal(copied.f.store.drafts.A.text, "other A 新页再添一行");
  assert.equal(copied.f.store.drafts[tailAt].text, "A tail", "原页的续稿一字未动");
});

test("页面一结束锁自动放开（不靠离页事件）：刷新、重开沿用原来的号，眼前还是自己的续稿", async t => {
  const storage = newStorage(),
    locks = newLocks();
  const pageA = {};
  const a = composerFixture(t, { storage, locks: locks.forPage(pageA) });
  await a.f.claimTabId();
  a.settle("A");
  // 这一页没了（刷新、关掉、崩掉都一样）：浏览器把它攥着的锁自动放开，不派 pagehide、也没有任何清理要等
  locks.end(pageA);
  a.restore();
  const pageB = {};
  const fresh = draftContext(a.session, { storage, locks: locks.forPage(pageB) });
  const restoreFresh = fresh.f.useComposer(fresh.input);
  t.after(restoreFresh);
  await fresh.f.claimTabId();
  assert.equal(fresh.f.tabId(), a.f.tabId(), "同一标签页刷新、重开仍用原来的号");
  fresh.f.store.drafts = a.f.store.drafts;
  fresh.f.open("A");
  assert.equal(fresh.input.value, "A tail", "眼前仍是自己的续稿");
});

test("页签关掉后的孤儿续稿转成可取回的旧续稿：最新一格搬成 tail:<键>，不丢字", async t => {
  const storage = newStorage(),
    locks = newLocks();
  const pageA = {};
  const a = composerFixture(t, { storage, locks: locks.forPage(pageA) });
  await a.f.claimTabId();
  a.settle("A");
  const deadAt = a.f.tailKey("A");
  const shared = a.f.store.drafts;
  // 同一对话键还有一格更早关掉的页签续稿：只搬最新的一格
  shared["tail:deadOld:A"] = { text: "older orphan", attachments: [], quote: null, updatedAt: 1 };
  shared[deadAt] = { ...shared[deadAt], updatedAt: 5 };
  locks.end(pageA); // A 页关掉，锁放开
  a.restore();
  const pageB = {};
  const b = draftContext(newSession(), { storage, locks: locks.forPage(pageB) });
  const restoreB = b.f.useComposer(b.input);
  t.after(restoreB);
  await b.f.claimTabId();
  b.f.store.drafts = shared;
  assert.equal(await b.f.adoptOrphanTails(), 1, "只搬最新的一格");
  assert.equal(shared[b.f.TAIL_DRAFT_PREFIX + "A"].text, "A tail", "最新那格成了旧续稿");
  assert.equal(shared[deadAt], undefined, "死页签那格搬走了");
  assert.equal(shared["tail:deadOld:A"].text, "older orphan", "更早的那格原样留着，不丢字");
  b.f.open("A");
  assert.equal(b.f.oldTailDraft("A").text, "A tail");
  assert.equal(b.f.takeOldTail("A"), true);
  assert.equal(b.input.value, "A tail", "关页后孤儿续稿能取回");
});

test("活页签的续稿不算孤儿：另一页不搬它，也不盖自己的", async t => {
  const storage = newStorage(),
    locks = newLocks();
  const pageA = {};
  const a = composerFixture(t, { storage, locks: locks.forPage(pageA) });
  await a.f.claimTabId();
  a.settle("A");
  const tailAt = a.f.tailKey("A");
  const shared = a.f.store.drafts;
  a.restore();
  const pageB = {};
  const b = draftContext(newSession(), { storage, locks: locks.forPage(pageB) });
  const restoreB = b.f.useComposer(b.input);
  t.after(restoreB);
  await b.f.claimTabId();
  b.f.store.drafts = shared;
  assert.equal(await b.f.adoptOrphanTails(), 0, "A 页还攥着锁，不算孤儿");
  assert.equal(shared[tailAt].text, "A tail");
  assert.equal(shared["tail:A"], undefined, "没有搬成旧续稿");
  assert.equal(b.f.oldTailDraft("A"), undefined);
});

test("孤儿续稿不盖已有的旧续稿格；没有 Web Locks 时安全降级原样留着", async t => {
  const locks = newLocks();
  const deadAt = "tail:dead:A";
  const shared = {
    A: { text: "shared", attachments: [], quote: null, updatedAt: 1 },
    [deadAt]: { text: "orphan", attachments: [], quote: null, updatedAt: 9 },
    "tail:A": { text: "old tail", attachments: [], quote: null, updatedAt: 2 }
  };
  const fallback = draftContext();
  const restoreFallback = fallback.f.useComposer(fallback.input);
  try {
    fallback.f.store.drafts = { [deadAt]: { text: "orphan", attachments: [], quote: null, updatedAt: 9 } };
    assert.equal(await fallback.f.adoptOrphanTails(), 0, "没有 Web Locks 时不动");
    assert.equal(fallback.f.store.drafts[deadAt].text, "orphan", "死格原样留着");
  } finally {
    restoreFallback();
  }
  const pageB = {};
  const b = draftContext(newSession(), { locks: locks.forPage(pageB) });
  const restoreB = b.f.useComposer(b.input);
  t.after(restoreB);
  await b.f.claimTabId();
  b.f.store.drafts = shared;
  assert.equal(await b.f.adoptOrphanTails(), 0, "已有旧续稿格就不搬");
  assert.equal(shared["tail:A"].text, "old tail", "已有旧续稿格不被盖");
  assert.equal(shared[deadAt].text, "orphan", "那格留着");
});

test("死页签留下的空续稿格顺手清掉，活页签的空续稿不动", async t => {
  const locks = newLocks();
  const livePage = {};
  const liveCtx = draftContext(newSession(), { locks: locks.forPage(livePage) });
  const restoreLive = liveCtx.f.useComposer(liveCtx.input);
  await liveCtx.f.claimTabId();
  const liveAt = liveCtx.f.tailKey("A");
  restoreLive();
  const pageB = {};
  const b = draftContext(newSession(), { locks: locks.forPage(pageB) });
  const restoreB = b.f.useComposer(b.input);
  t.after(restoreB);
  await b.f.claimTabId();
  b.f.store.drafts = {
    "tail:deadEmpty:A": { text: "", attachments: [], quote: null, updatedAt: 1 },
    [liveAt]: { text: "", attachments: [], quote: null, updatedAt: 2 }
  };
  assert.equal(await b.f.adoptOrphanTails(), 0, "空续稿不计入收编数");
  assert.equal("tail:deadEmpty:A" in b.f.store.drafts, false, "死页签的空续稿已清掉");
  assert.equal(liveAt in b.f.store.drafts, true, "活页签的格不动");
});

test("#626 的无页签旧续稿：不自动填框、不盖共享草稿，点了取回才搬成本页续稿、刷新仍在", t => {
  const ctx = draftContext();
  const { f, input } = ctx;
  const restore = f.useComposer(input);
  t.after(restore);
  const oldAt = f.TAIL_DRAFT_PREFIX + "A";
  f.store.drafts = {
    A: { text: "shared", attachments: [], quote: null, updatedAt: 1 },
    [oldAt]: { text: "old tail", attachments: [], quote: { text: "old quote" }, updatedAt: 2 }
  };
  f.open("A");
  assert.equal(input.value, "shared", "旧续稿不自动塞进输入框");
  assert.equal(f.oldTailDraft("A").text, "old tail");
  assert.equal(f.store.drafts.A.text, "shared", "共享草稿没被动");
  assert.equal(f.takeOldTail("A"), true);
  assert.equal(input.value, "old tail", "取回后输入框换成旧稿");
  assert.equal(f.extras().quote?.text, "old quote", "引文一并回");
  assert.equal(f.tailDraft("A").text, "old tail", "搬成了本页签的续稿");
  assert.equal(f.store.drafts[oldAt], undefined, "旧格删掉");
  assert.equal(f.store.drafts.A.text, "shared", "共享草稿还在原处");
  const persisted = JSON.parse(JSON.stringify(f.store.drafts));
  restore();
  const fresh = draftContext(ctx.session);
  const restoreFresh = fresh.f.useComposer(fresh.input);
  try {
    fresh.f.store.drafts = persisted;
    fresh.f.open("A");
    assert.equal(fresh.input.value, "old tail", "取回后刷新仍在");
    assert.equal(fresh.f.extras().quote?.text, "old quote");
    assert.equal(fresh.f.oldTailDraft("A"), undefined, "旧格没了，取回入口也不再出现");
  } finally {
    restoreFresh();
  }
});

test("本页签已有自己的续稿：旧续稿不露头、取不回来，也盖不掉新稿", t => {
  const ctx = draftContext();
  const { f, input } = ctx;
  const restore = f.useComposer(input);
  t.after(restore);
  const oldAt = f.TAIL_DRAFT_PREFIX + "A";
  f.store.drafts = {
    A: { text: "shared", attachments: [], quote: null, updatedAt: 1 },
    [oldAt]: { text: "old tail", attachments: [], quote: null, updatedAt: 2 },
    [f.tailKey("A")]: { text: "new tail", attachments: [], quote: null, updatedAt: 3 }
  };
  f.open("A");
  assert.equal(input.value, "new tail", "眼前是本页的新续稿");
  assert.equal(f.oldTailDraft("A"), undefined, "旧续稿不再露头");
  assert.equal(f.takeOldTail("A"), false, "取不回来");
  assert.equal(f.tailDraft("A").text, "new tail", "新续稿没被旧稿盖掉");
  assert.equal(f.store.drafts[oldAt].text, "old tail", "旧格原样留着");
});

test("清空本页续稿后「取回旧续稿」入口随之露出来", t => {
  const input = { value: "", style: {} };
  const oldEl = {
    hidden: true,
    disabled: false,
    classList: {
      toggle(name, on) {
        if (name === "hidden") oldEl.hidden = on;
      }
    }
  };
  const f = load([
    "persistDraft",
    "oldTailDraft",
    "tailDraft",
    "tailKey",
    "TAIL_DRAFT_PREFIX",
    "store",
    "open: id => { currentId = id; restoreDraft(); }",
    `setup: (input, oldEl) => {
      bootstrap.store = { root: "test" };
      store.conversations = [{ id: "A", messages: [], forks: [], threads: [] }];
      store.drafts = {
        A: { text: "shared", attachments: [], quote: null, updatedAt: 1 },
        [TAIL_DRAFT_PREFIX + "A"]: { text: "old tail", attachments: [], quote: null, updatedAt: 2 },
        [tailKey("A")]: { text: "new tail", attachments: [], quote: null, updatedAt: 3 }
      };
      pendingAttachments = []; pendingQuote = null;
      const previousOne = document.querySelector, previousAll = document.querySelectorAll;
      document.querySelector = selector => (selector === "#chatInput" ? input : null);
      document.querySelectorAll = selector => (selector === "[data-take-old-tail]" ? [oldEl] : []);
      renderAttachments = renderQuote = grow = () => {};
      saveStoreSoon = () => {};
      return { restore: () => { document.querySelector = previousOne; document.querySelectorAll = previousAll; } };
    }`
  ]);
  const { restore } = f.setup(input, oldEl);
  t.after(restore);
  f.open("A");
  assert.equal(oldEl.hidden, true, "本页有续稿时旧稿入口藏着");
  input.value = "";
  f.persistDraft();
  assert.equal(f.tailDraft("A"), undefined, "本页续稿删空了");
  assert.equal(f.oldTailDraft("A").text, "old tail");
  assert.equal(oldEl.hidden, false, "入口随清空露出来");
});

test("取回旧续稿写完输入框后发送印也刷新（作答中从「止」回到「寄」）", t => {
  const input = { value: "", style: {} };
  const button = {
    dataset: {},
    innerHTML: "",
    title: "",
    disabled: false,
    classList: {
      toggled: {},
      toggle(name, on) {
        this.toggled[name] = !!on;
      }
    },
    setAttribute() {}
  };
  const f = load([
    "takeOldTail",
    "oldTailDraft",
    "tailDraft",
    "tailKey",
    "TAIL_DRAFT_PREFIX",
    "store",
    `setup: (input, button) => {
      bootstrap.store = { root: "test" };
      store.conversations = [{ id: "A", messages: [], forks: [], threads: [] }];
      store.drafts = {
        A: { text: "shared", attachments: [], quote: null, updatedAt: 1 },
        [TAIL_DRAFT_PREFIX + "A"]: { text: "old tail", attachments: [], quote: null, updatedAt: 2 }
      };
      currentId = "A";
      pendingAttachments = []; pendingQuote = null;
      const previousOne = document.querySelector, previousAll = document.querySelectorAll;
      document.querySelector = selector => (selector === "#chatInput" ? input : null);
      document.querySelectorAll = selector => (selector === ".send-trigger" ? [button] : []);
      renderAttachments = renderQuote = grow = () => {};
      conversationRunning = () => true;
      runningElsewhere = () => false;
      crewRunning = () => false;
      conversationDry = () => false;
      return { restore: () => { document.querySelector = previousOne; document.querySelectorAll = previousAll; } };
    }`
  ]);
  const { restore } = f.setup(input, button);
  t.after(restore);
  assert.equal(f.takeOldTail(), true);
  assert.equal(input.value, "old tail");
  assert.equal(button.dataset.glyph, "寄", "有稿了印从「止」回到「寄」");
  assert.equal(button.classList.toggled["empty"], false, "不再是空态");
  assert.equal(button.classList.toggled["stop-btn"], false);
});

test("备寄期间取不回旧续稿：旧稿不会被当成等待里新打的字剪掉开头", t => {
  const ctx = draftContext();
  const { f, input } = ctx;
  const restore = f.useComposer(input);
  t.after(restore);
  const oldAt = f.TAIL_DRAFT_PREFIX + "A";
  f.store.drafts = {
    A: { text: "abc", attachments: [], quote: null, updatedAt: 1 },
    [oldAt]: { text: "abc 旧稿的后半", attachments: [], quote: null, updatedAt: 2 }
  };
  f.open("A");
  assert.equal(input.value, "abc");
  const sent = f.composerSnapshot(input); // 点发送那一刻拍下的
  f.setPreparing(true);
  assert.equal(f.takeOldTail("A"), false, "备寄期间取不回来");
  assert.equal(input.value, "abc", "输入框仍是要寄出的那份");
  assert.equal(f.store.drafts[oldAt].text, "abc 旧稿的后半", "旧格原样留着");
  assert.equal(f.tailDraft("A"), undefined, "没有搬成本页续稿");
  f.takeComposer(input, "A", sent); // 准备完、寄出
  assert.equal(input.value, "");
  assert.equal(f.store.drafts[oldAt].text, "abc 旧稿的后半", "旧稿没被剪掉开头");
  f.setPreparing(false);
  assert.equal(f.takeOldTail("A"), true, "备寄完了能取回");
  assert.equal(input.value, "abc 旧稿的后半", "取回的是整份旧稿");
  assert.equal(f.tailDraft("A").text, "abc 旧稿的后半");
});

test("旧续稿入口在备寄期间禁用、寄完恢复", () => {
  const f = load([
    "renderOldTail",
    "TAIL_DRAFT_PREFIX",
    "store",
    "setPreparing: value => { sendPreparing = value; }",
    `setup: () => {
      currentId = "A";
      const previous = document.querySelectorAll;
      const el = { hidden: false, disabled: false, classList: { toggle(name, on) { if (name === "hidden") el.hidden = on; } } };
      document.querySelectorAll = selector => (selector === "[data-take-old-tail]" ? [el] : []);
      return { el, restore: () => { document.querySelectorAll = previous; } };
    }`
  ]);
  const { el, restore } = f.setup();
  try {
    f.store.drafts = {
      A: { text: "shared", attachments: [], quote: null, updatedAt: 1 },
      [f.TAIL_DRAFT_PREFIX + "A"]: { text: "old", attachments: [], quote: null, updatedAt: 2 }
    };
    f.renderOldTail();
    assert.equal(el.hidden, false);
    assert.equal(el.disabled, false);
    f.setPreparing(true);
    f.renderOldTail();
    assert.equal(el.hidden, false, "入口还露着，只是禁用");
    assert.equal(el.disabled, true);
    f.setPreparing(false);
    f.renderOldTail();
    assert.equal(el.disabled, false, "寄完恢复");
    delete f.store.drafts[f.TAIL_DRAFT_PREFIX + "A"];
    f.renderOldTail();
    assert.equal(el.hidden, true);
  } finally {
    restore();
  }
});

test("点发送进入备寄：旧续稿入口随即禁用，寄完恢复", async () => {
  let release;
  const gate = new Promise(resolve => (release = resolve));
  const field = { value: "abc", style: {} };
  const f = load([
    "sendOrStop",
    "doc: () => document",
    `setup: (field, gate) => {
      store.conversations = [{ id: "c", messages: [], forks: [], threads: [] }];
      currentId = "c";
      store.drafts = { "tail:c": { text: "abc 旧稿", attachments: [], quote: null, updatedAt: 1 } };
      pendingAttachments = []; pendingQuote = null;
      const previousOne = document.querySelector, previousAll = document.querySelectorAll;
      const el = { hidden: false, disabled: false, classList: { toggle(name, on) { if (name === "hidden") el.hidden = on; } } };
      document.querySelector = () => field;
      document.querySelectorAll = selector => (selector === "[data-take-old-tail]" ? [el] : []);
      renderSendButtons = renderAttachments = renderQuote = () => {};
      activeProfile = () => ({ id: "p" }); quotaBlocked = () => false;
      prepareTurn = () => gate; startTurn = async () => {};
      return { el, restore: () => { document.querySelector = previousOne; document.querySelectorAll = previousAll; } };
    }`
  ]);
  const { el, restore } = f.setup(field, gate);
  let sending;
  try {
    sending = f.sendOrStop();
    assert.equal(el.hidden, false, "有旧稿时入口露着");
    assert.equal(el.disabled, true, "备寄期间入口禁用");
    release(true);
    await sending;
    assert.equal(el.disabled, false, "寄完恢复");
  } finally {
    release(true);
    await sending;
    restore();
  }
});
