import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

function setup(t, nested = false, raw = false) {
  const f = load([
    "workRefresh",
    "workDrafts",
    `init: function (nested, raw, get) {
  let activations = 0;
  const dir = nested ? "C:/project/sub" : "C:/project",
    tab = { path: dir + "/demo.html", raw },
    frame = { form: "unsaved visitor input" },
    note = { textContent: "" };
  work.open = true;
  work.mode = "list";
  work.root = "C:/project";
  work.active = 0;
  work.tabs = [tab];
  work.entries = nested ? [] : [{ path: "demo.html", size: 2, modifiedAt: "before" }];
  if (nested) {
    work.expanded.add(dir);
    work.branches.set(dir, { ready: true, entries: [{ path: "demo.html", size: 2, modifiedAt: "before" }], dirs: [] });
  }
  workSyncChangeReply = workPaint = workPaintOpenDiff = () => {};
  workViewingTarget = () => ({ same: true, own: tab.path, tab, version: raw ? { revision: viewerRevision, stamp: "before" } : null });
  stampOf = async () => get().length ? "after" : "";
  localFileUrl = file => file;
  const query = document.querySelector;
  document.querySelector = selector => selector === "#fileViewerStage [data-work-html-preview]" ? (raw ? null : frame) : selector === "#fileViewerNote" ? note : query(selector);
  bridge = async (_route, body) => ({ entries: body.root === dir ? get() : [] });
  workActivate = () => { activations++; viewerRevision++; note.textContent = ""; };
  return { activations: () => activations, note, frame, dir, tab, reset: () => { document.querySelector = query; } };
}`
  ]);
  let entries = [{ path: "demo.html", size: 3, modifiedAt: "after" }];
  const fixture = f.init(nested, raw, () => entries);
  t.after(fixture.reset);
  return { ...f, ...fixture, setEntries: value => (entries = value) };
}

for (const nested of [false, true]) {
  test((nested ? "下层" : "首层") + "交互预览在后台刷新时保留现场，主动刷新后才重载", async t => {
    const f = setup(t, nested);
    await f.workRefresh();
    assert.equal(f.activations(), 0);
    assert.equal(f.frame.form, "unsaved visitor input");
    assert.match(f.note.textContent, /刷新/);

    await f.workRefresh(); // 第二趟的目录快照已相同，提示仍留着
    assert.equal(f.activations(), 0);
    assert.match(f.note.textContent, /刷新/);

    await f.workRefresh(true); // 不要求磁盘再改一次
    assert.equal(f.activations(), 1);
    assert.equal(f.note.textContent, "");
  });
}

test("源码预览随磁盘刷新，尚有编辑稿的网页也不受干扰", async t => {
  const source = setup(t, false, true);
  await source.workRefresh();
  assert.equal(source.activations(), 1);
  assert.equal(source.note.textContent, "");

  const editing = setup(t);
  editing.workDrafts.set(editing.tab.path, {});
  await editing.workRefresh();
  await editing.workRefresh(true);
  assert.equal(editing.activations(), 0);
  assert.equal(editing.note.textContent, "");
});

test("缺失文件不使自动或主动刷新丢掉仍可用的网页现场", async t => {
  const f = setup(t);
  f.setEntries([]);
  await f.workRefresh();
  await f.workRefresh(true);
  assert.equal(f.activations(), 0);
  assert.equal(f.note.textContent, "");
});
