// 报告 06：等着开工的工夫，别页把这一稿换成了另一份（abc → abc next）。寄出时按前缀相减会只剩 next，
// 一删了之更是整个抹掉。按稿的修订认出「这是人家新写的一份」，整份留着。
// 修订按每一个键各自记：换过对话、寄出的还是先前那一键时也认得出；同步采用过来的那份不算外来的。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const f = load([
  "takeComposer",
  "restoreDraft",
  "useComposer: input => { document.querySelector = () => input; renderAttachments = renderQuote = () => {}; }",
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

test("keeps a locally typed unsent tail without overwriting the newer shared draft", () => {
  const key = f.draftKey();
  const input = { value: "abc", style: {} };
  f.store.drafts = {};
  put(key, "abc", 10);
  f.markDraftSynced(input);
  f.useComposer(input);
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
