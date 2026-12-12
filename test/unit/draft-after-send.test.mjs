// 报告 06：等着开工的工夫，别页把这一稿换成了另一份（abc → abc next）。寄出时按前缀相减会只剩 next，
// 一删了之更是整个抹掉。按稿的修订认出「这是人家新写的一份」，整份留着。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const f = load(["settleComposerDraft", "draftKey", "store"]);
const snapshot = content => ({ content, attachments: [], quote: null });
const local = text => ({ text, attachments: [], quote: null });

test("别页换过这一稿：寄出后存储里整份还在", () => {
  const key = f.draftKey();
  f.store.drafts = { [key]: { text: "abc next", attachments: [], quote: null, updatedAt: 2 } };
  const rest = f.settleComposerDraft(key, local("abc"), snapshot("abc"), true);
  assert.equal(f.store.drafts[key]?.text, "abc next");
  assert.equal(rest.text, "");
});

test("本页接着打的：寄出后只留新增的那一截", () => {
  const key = f.draftKey();
  f.store.drafts = { [key]: { text: "abcdef", attachments: [], quote: null, updatedAt: 3 } };
  const rest = f.settleComposerDraft(key, local("abcdef"), snapshot("abc"), false);
  assert.equal(rest.text, "def");
  assert.equal(f.store.drafts[key]?.text, "def");
});
