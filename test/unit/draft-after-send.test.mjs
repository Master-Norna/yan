// 报告 06：等着开工的工夫，别页把这一稿换成了另一份（abc → abc next）。寄出时按前缀相减会只剩 next，
// 一删了之更是整个抹掉。按稿的修订认出「这是人家新写的一份」，整份留着。
// 修订按每一个键各自记：换过对话、寄出的还是先前那一键时也认得出；同步采用过来的那份不算外来的。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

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

// 一份页面闭包与它的输入框：关页重开就是另起一份，只带上存下来的 store.drafts
function draftContext() {
  const input = { value: "", style: {} };
  const f = load([
    "draftKey",
    "composerSnapshot",
    "takeComposer",
    "restoreDraft",
    "syncMainDraftInput",
    "persistDraft",
    "attachmentKeepIds",
    "tailDraft",
    "store",
    "useComposer: input => { const previous = document.querySelector; document.querySelector = () => input; renderAttachments = renderQuote = () => {}; return () => { document.querySelector = previous; }; }",
    "open: id => { currentId = id; restoreDraft(); }",
    "extras: () => ({ attachments: pendingAttachments, quote: pendingQuote })",
    "putExtras: (attachments, quote) => { pendingAttachments = attachments; pendingQuote = quote; }",
    "changeScope: () => { bootstrap.store = {}; }"
  ]);
  return { f, input };
}
function composerFixture(t) {
  const ctx = draftContext();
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

test("续稿与草稿同存 store.drafts：关页重开（新闭包只带配置里那份）后面上还是它", t => {
  const { f, settle, restore } = composerFixture(t);
  settle("A");
  // 存在 store.drafts 的 tail:<键> 一格，与别页换过的那份草稿（键 A）各占一格
  assert.equal(f.store.drafts["tail:A"].text, "A tail");
  assert.equal(f.store.drafts.A.text, "other A");
  const persisted = JSON.parse(JSON.stringify(f.store.drafts));
  restore(); // 先撤下 document.querySelector 的替身，才能再载一份页面闭包
  const fresh = draftContext();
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
