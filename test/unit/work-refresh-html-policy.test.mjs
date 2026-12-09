import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

async function setup(t, { nested = false, raw = false, listed = true, preview = null } = {}) {
  const f = load([
    "work",
    "workRefresh",
    "workSwitch",
    "workDrafts",
    `init: function (path, raw, entries, calls, list, preview) {
  const tab = { path, raw },
    stage = { querySelector: () => null },
    note = { textContent: "", set innerHTML(value) { this.textContent = value; } };
  let frame = null;
  Object.defineProperty(stage, "innerHTML", {
    set(html) { frame = html.includes("data-work-html-preview") ? { form: "" } : null; }
  });
  work.open = true;
  work.root = "C:/project";
  work.active = 0;
  work.tabs = [tab];
  work.entries = entries;
  workSyncChangeReply = workPaint = workPaintOpenDiff = workSyncViewerText = renderEnhancements = () => {};
  workChangedFiles = () => [];
  isShown = () => true;
  closeWorkspaceHtmlPreview = () => {};
  const query = document.querySelector;
  document.querySelector = selector => selector === "#fileViewerStage" ? stage : selector === "#fileViewerStage [data-work-html-preview]" ? frame : selector === "#fileViewerStage .file-viewer-note" ? null : selector === "#fileViewerNote" ? note : query(selector);
  bridge = async (route, body) => {
    if (route === "/api/work/html-preview") {
      await preview?.();
      return { id: "preview", url: "http://localhost:9876/demo.html" };
    }
    calls.lists.push(body.root);
    return list(body.root);
  };
  const open = () => openFileViewer({ file: path }, "", null, "stage", raw);
  workActivate = index => {
    calls.reloads.push(index);
    return calls.opening = open();
  };
  return {
    open, note, frame: () => frame,
    paint: fn => { workPaint = fn; },
    reset: () => { document.querySelector = query; }
  };
}`
  ]);
  const dir = nested ? "C:/project/sub" : "C:/project",
    path = dir + "/demo.html",
    calls = { lists: [], heads: [], reloads: [] },
    entries = [{ path: "demo.html", size: 2, modifiedAt: "before" }];
  let stamp = 'W/"2-1000"',
    listingFails = false;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(new URL(url, "http://localhost").searchParams.get("file"), path, "只查 HTML 本件的版本");
    if (options.method === "HEAD") calls.heads.push(path);
    if (!stamp) return new Response(null, { status: 404 });
    return new Response(options.method === "HEAD" ? null : "ok", { headers: { etag: stamp } });
  });
  const io = f.init(
    path,
    raw,
    listed && !nested ? entries : [],
    calls,
    root => {
      if (listingFails) throw Error("directory listing unavailable");
      // 目录显示的大小与时间不变：本件的版本由原件接口给出，不由列表推断。
      return { entries: root === dir && stamp ? entries : [] };
    },
    preview
  );
  t.after(io.reset);
  const opening = io.open();
  if (!preview) await opening;
  return {
    ...f,
    ...io,
    path,
    dir,
    calls,
    opening,
    change: () => (stamp = 'W/"2-1001"'),
    remove: () => (stamp = ""),
    failList: value => (listingFails = value)
  };
}

for (const [label, scenario] of [
  ["没有旧目录列表", { listed: false }],
  ["文件在折叠的子目录下", { nested: true }],
  ["目录列表失败后恢复", { recover: true }]
]) {
  test(`后台刷新：${label}也提示网页已更新，但保留交互现场`, async t => {
    const f = await setup(t, scenario),
      frame = f.frame();
    frame.form = "未保存的表单";
    if (scenario.recover) {
      f.failList(true);
      await f.workRefresh();
      assert.match(f.work.error, /unavailable/);
      f.failList(false);
    }
    assert.equal(f.note.textContent, "");
    f.change();
    await f.workRefresh();
    await f.workRefresh(); // 不能把「刚检查过的版本」当成 iframe 打开的版本。
    assert.deepEqual(f.calls.reloads, []);
    assert.equal(f.frame(), frame);
    assert.equal(f.frame().form, "未保存的表单");
    assert.match(f.note.textContent, /刷新目录/);

    await f.workRefresh(true);
    await f.calls.opening;
    assert.deepEqual(f.calls.reloads, [0]);
    assert.notEqual(f.frame(), frame);
    assert.equal(f.note.textContent, "");
    await f.workRefresh();
    assert.equal(f.note.textContent, "", "主动重载已采用磁盘新版");
    if (scenario.nested)
      assert.ok(
        f.calls.lists.every(root => root === "C:/project"),
        "主动刷新不必读取折叠的子目录"
      );
  });
}

test("根列表与展开的子目录一同刷新时，只查一次预览原件", async t => {
  const f = await setup(t, { nested: true });
  f.work.expanded.add(f.dir);
  assert.deepEqual(f.calls.heads.splice(0), [f.path], "装框前只取一次初始版本");
  f.change();
  await f.workRefresh();
  assert.deepEqual(f.calls.lists, [f.work.root, f.dir]);
  assert.deepEqual(f.calls.heads, [f.path]);
  assert.deepEqual(f.calls.reloads, []);
  assert.match(f.note.textContent, /刷新目录/);
});

test("刷新先画完目录时，等同一代网页装上后仅提示更新", async t => {
  const starting = Promise.withResolvers(),
    preview = Promise.withResolvers(),
    painted = Promise.withResolvers();
  const f = await setup(t, {
    preview: () => {
      starting.resolve();
      return preview.promise;
    }
  });
  await starting.promise;
  f.paint(painted.resolve);
  f.change();
  const refresh = f.workRefresh();
  await painted.promise;
  assert.equal(f.frame(), null);
  assert.deepEqual(f.calls.heads.splice(0), [f.path], "只有装框前的版本查询");
  preview.resolve();
  await f.opening;
  const frame = f.frame();
  assert.ok(frame);
  await refresh;
  assert.equal(f.frame(), frame);
  assert.deepEqual(f.calls.heads, [f.path]);
  assert.deepEqual(f.calls.reloads, []);
  assert.match(f.note.textContent, /刷新目录/);
});

test("改动面清掉目录快照后，后台仍可提示，主动刷新可重载", async t => {
  const f = await setup(t);
  f.workSwitch("changes");
  assert.deepEqual(f.work.entries, []);
  const frame = f.frame();
  f.change();
  await f.workRefresh();
  assert.equal(f.frame(), frame);
  assert.match(f.note.textContent, /刷新目录/);
  await f.workRefresh(true);
  await f.calls.opening;
  assert.deepEqual(f.calls.reloads, [0]);
  assert.notEqual(f.frame(), frame);
});

test("HTML 本件没变也可以主动重载，供人更新相对资源", async t => {
  const f = await setup(t);
  await f.workRefresh();
  assert.equal(f.note.textContent, "");
  assert.deepEqual(f.calls.reloads, []);
  await f.workRefresh(true);
  await f.calls.opening;
  assert.deepEqual(f.calls.reloads, [0]);
});

test("HTML 源码照正文策略自动刷新", async t => {
  const f = await setup(t, { raw: true, listed: false });
  f.change();
  await f.workRefresh();
  await f.calls.opening;
  assert.deepEqual(f.calls.reloads, [0]);
  assert.equal(f.note.textContent, "");
});

for (const reason of ["有编辑稿", "只借看", "文件已删"]) {
  test(`${reason}时自动或主动刷新都不丢掉网页现场`, async t => {
    const f = await setup(t),
      frame = f.frame();
    if (reason === "有编辑稿") f.workDrafts.set(f.path, {});
    if (reason === "只借看") f.work.tabs[0] = { path: "C:/project/original.md" };
    if (reason === "文件已删") f.remove();
    else f.change();
    await f.workRefresh();
    await f.workRefresh(true);
    assert.deepEqual(f.calls.reloads, []);
    assert.equal(f.frame(), frame);
    assert.equal(f.note.textContent, "");
  });
}
