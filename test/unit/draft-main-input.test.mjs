// 主输入框的草稿：几页共用一份 store.drafts。别页刚写的稿同步进来时，本页若一个字都没动过（输入框空着、或还停着旧的），
// 离页、切对话都不该拿它去删掉、盖掉那份稿——从前 persistDraft 见空就删键、有稿就把输入框写回去。
// 旁注那套同理（见 10-side-notes.js 的 syncSideDraftInput 与它的输入监听）。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const names = [
  "persistDraft",
  "restoreDraft",
  "adoptConfig",
  "metaOf",
  "store",
  "bootstrap",
  "document",
  `snapshot: () => ({ attachments: pendingAttachments.map(file => ({ ...file })), quote: pendingQuote })`,
  `setup: input => {
    bootstrap.store = { root: "test" };
    const c = { id: "X", messages: [] };
    store.conversations = [c];
    store.drafts = {};
    currentId = c.id;
    view = "chat";
    const query = document.querySelector;
    document.querySelector = selector => (selector === "#chatInput" ? input : query(selector));
    document.activeElement = null;
    grow = renderQuote = renderAttachments = saveStoreSoon = saveStore = applyAppearance = () => {};
    refreshTrailAppearance = renderHeader = renderHistory = renderQuota = renderSettings = writeMeta = () => {};
    restoreDraft();
    return () => {
      document.querySelector = query;
      document.activeElement = null;
    };
  }`
];
const newInput = () => ({ value: "", style: {}, scrollHeight: 40 });
// 别页写了半句、已落进配置：这一页经 refreshConfigFromDisk 或自己的 409 合并换进来
const otherPageWrites = (f, text, attachments = [], quote = null) => {
  const config = structuredClone(f.metaOf());
  config.drafts = { ...config.drafts, X: { text, attachments, quote, updatedAt: 2 } };
  f.adoptConfig(config, Date.now());
};

test("输入框空着：别页的新稿投得进来，离页也不会把它删掉", () => {
  const input = newInput();
  const f = load(names);
  const restore = f.setup(input);
  try {
    otherPageWrites(f, "别页新稿");
    assert.equal(f.store.drafts.X?.text, "别页新稿");
    assert.equal(input.value, "别页新稿", "没在打字：把配置里的稿投回输入框");
    f.persistDraft();
    assert.equal(f.store.drafts.X?.text, "别页新稿", "这一页没动过，不该把键删掉");
  } finally {
    restore();
  }
});

test("正打着字：不投影，没添一个字也就不拿空输入框去删键", () => {
  const input = newInput();
  const f = load(names);
  const restore = f.setup(input);
  try {
    f.document.activeElement = input;
    otherPageWrites(f, "别页新稿");
    assert.equal(input.value, "", "正打着字：不把输入框里的字换成别页的");
    f.persistDraft();
    assert.equal(f.store.drafts.X?.text, "别页新稿", "一个字没添，别拿空输入框删掉别页的稿");
  } finally {
    restore();
  }
});

test("输入框还停着旧稿：不写回盖掉别页的新稿，本页真改了才轮到它", () => {
  const input = newInput();
  const f = load(names);
  const restore = f.setup(input);
  try {
    input.value = "abc";
    f.persistDraft();
    assert.equal(f.store.drafts.X?.text, "abc", "本页自己写的稿照旧落进配置");
    f.document.activeElement = input;
    otherPageWrites(f, "abc 又添了一句");
    assert.equal(input.value, "abc", "正打着字：眼前这一份不动");
    f.persistDraft();
    assert.equal(f.store.drafts.X?.text, "abc 又添了一句", "旧输入框不该把别页的新稿盖回去");
    // 本页接着改：这时输入框里的字就是本页的意思了，该写入
    input.value = "abc 改由本页来";
    f.persistDraft();
    assert.equal(f.store.drafts.X?.text, "abc 改由本页来");
  } finally {
    restore();
  }
});

test("没在打字：输入框换成别页的稿，不接着写就不算改过（updatedAt 也不动）", () => {
  const input = newInput();
  const f = load(names);
  const restore = f.setup(input);
  try {
    input.value = "abc";
    f.persistDraft();
    const saved = f.store.drafts.X;
    f.persistDraft();
    f.persistDraft();
    assert.equal(f.store.drafts.X, saved, "没动过就不重写一份（三方合并据此认谁改过）");
    otherPageWrites(f, "abc 又添了一句");
    assert.equal(input.value, "abc 又添了一句");
    f.persistDraft();
    assert.equal(f.store.drafts.X?.text, "abc 又添了一句");
    input.value = "";
    f.persistDraft();
    assert.equal(f.store.drafts.X, undefined, "本页真清空了就删键");
  } finally {
    restore();
  }
});

test("跨页更新文件和引文时，聚焦只保护文字，不把已移除的附件带回去", () => {
  const input = newInput();
  const f = load(names);
  const restore = f.setup(input);
  try {
    const old = { id: "old", name: "old.txt" };
    const next = { id: "new", name: "new.txt" };
    const quote = { text: "同样的字", messageId: "", url: "https://example.test/new" };
    otherPageWrites(f, "初稿", [old], { ...quote, url: "https://example.test/old" });
    assert.deepEqual(f.snapshot().attachments, [old]);
    f.document.activeElement = input;
    otherPageWrites(f, "别页也改了字", [next], quote);
    assert.equal(input.value, "初稿");
    assert.deepEqual(f.snapshot().attachments, [next]);
    assert.equal(f.snapshot().quote.url, quote.url);
    input.value = "本页继续写";
    f.persistDraft();
    assert.deepEqual(f.store.drafts.X.attachments, [next]);
    assert.equal(f.store.drafts.X.quote.url, quote.url);
    otherPageWrites(f, "别页删掉附件与引文");
    assert.deepEqual(f.snapshot().attachments, []);
    assert.equal(f.snapshot().quote, null);
  } finally {
    restore();
  }
});
