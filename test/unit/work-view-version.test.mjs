import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

async function fixture(path = "C:/work/note.md") {
  const f = load([
    "work",
    "workRefresh",
    "openFileViewer",
    `setup: (path, reloads, old) => {
      work.open = true;
      work.root = "C:/work";
      work.mode = "list";
      work.entries = [];
      work.tabs = [{ path, diff: false }, { path: "C:/work/other.md", diff: false }];
      work.active = 0;
      workPaint = workPaintOpenDiff = workSyncViewerText = renderEnhancements = () => {};
      workActivate = at => reloads.push(at);
      viewerReader = async () => ({ stamp: old, viewedStamp: old });
      fileViewerBody = async () => "<p>old preview</p>";
      isShown = () => true;
      const query = document.querySelector;
      document.querySelector = selector => selector === "#fileViewerStage .file-viewer-note" ? null : query(selector);
      return {
        fetch: fn => { bridge = fn; },
        stamp: fn => { stampOf = fn; },
        body: fn => { fileViewerBody = fn; },
        paint: fn => { workPaint = fn; },
        draft: () => workDrafts.set(path, { text: "unsaved" }),
        select: id => { work.active = id; }
      };
    }`
  ]);
  const reloads = [],
    old = 'W/"3-1000"',
    changed = 'W/"3-1001"';
  const io = f.setup(path, reloads, old);
  io.fetch(async () => ({ entries: [{ path: "note.md", size: 3, modifiedAt: "2000-01-02T00:00:00.000Z" }] }));
  io.stamp(async () => changed);
  await f.openFileViewer({ file: path }, "", null, "stage");
  return { ...f, io, reloads, old, changed };
}

test("刷新恢复后，目录没有旧快照也要重读已经显示的旧正文", async () => {
  const f = await fixture();
  await f.workRefresh();
  assert.deepEqual(f.reloads, [0]);
});

test("折叠的子目录里仍在查看的文件照样刷新", async () => {
  const f = await fixture("C:/work/sub/note.md");
  await f.workRefresh();
  assert.deepEqual(f.reloads, [0]);
});

test("同一预览版本、未保存草稿、文件暂时读不到都不重读", async () => {
  const f = await fixture();
  for (const stamp of [f.old, ""]) {
    f.io.stamp(async () => stamp);
    await f.workRefresh();
  }
  f.io.stamp(async () => f.changed);
  f.io.draft();
  await f.workRefresh();
  assert.deepEqual(f.reloads, []);
});

test("校对正文版本时切换页签，不让迟到回执重新打开旧签", async () => {
  const f = await fixture();
  const pending = Promise.withResolvers(),
    started = Promise.withResolvers();
  f.io.stamp(() => {
    started.resolve();
    return pending.promise;
  });
  const refresh = f.workRefresh();
  const didAsk = await Promise.race([started.promise.then(() => true), refresh.then(() => false)]);
  assert.ok(didAsk, "刷新必须核对当前正文的版本");
  f.io.select(1);
  pending.resolve(f.changed);
  await refresh;
  assert.deepEqual(f.reloads, []);
});

async function refreshDuringLoad() {
  const f = await fixture(),
    body = Promise.withResolvers(),
    reading = Promise.withResolvers(),
    listing = Promise.withResolvers(),
    painted = Promise.withResolvers();
  f.io.body(() => {
    reading.resolve();
    return body.promise;
  });
  f.io.fetch(() => listing.promise);
  f.io.paint(painted.resolve);
  const path = f.work.tabs[0].path,
    open = () => f.openFileViewer({ file: path }, "", null, "stage"),
    opening = open(),
    checks = [];
  await reading.promise;
  f.io.stamp(async url => {
    checks.push(url);
    return f.changed;
  });
  const refresh = f.workRefresh();
  return { ...f, body, listing, painted, open, opening, refresh, checks };
}

for (const bodyFirst of [true, false]) {
  test(`刷新发起时仍在取正文，${bodyFirst ? "正文先到" : "目录先到"}也要核对装上的版本`, async () => {
    const f = await refreshDuringLoad();
    if (bodyFirst) {
      f.body.resolve("<p>先前取出的旧正文</p>");
      await f.opening;
    }
    f.listing.resolve({ entries: [] });
    await f.painted.promise;
    if (!bodyFirst) {
      assert.equal(f.checks.length, 0, "正文没装上时不核对盘上版本");
      f.body.resolve("<p>先前取出的旧正文</p>");
    }
    await Promise.all([f.opening, f.refresh]);
    assert.deepEqual(f.reloads, [0]);
    assert.equal(f.checks.length, 1);
  });
}

for (const reopen of [true, false]) {
  test(`等候正文时${reopen ? "重新打开同一页签" : "有了草稿"}，旧刷新不得重读`, async () => {
    const f = await refreshDuringLoad();
    f.listing.resolve({ entries: [] });
    await f.painted.promise;
    if (reopen) {
      f.io.body(async () => "<p>新一代预览</p>");
      await f.open();
    } else f.io.draft();
    f.body.resolve("<p>先前取出的旧正文</p>");
    await Promise.all([f.opening, f.refresh]);
    assert.deepEqual(f.reloads, []);
    assert.equal(f.checks.length, 0);
  });
}

// HEAD 与 GET 之间同大小写回时，最终记号必须跟正文回包走。
test("正文的 Range 响应 ETag 覆盖此前的 HEAD", async t => {
  const { urlReader } = load(["urlReader"]);
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("new", { status: 206, headers: { etag: 'W/"3-1001"', "content-range": "bytes 0-2/3" } })
  );
  const reader = urlReader("/api/archive/file", { stamp: 'W/"3-1000"' });
  assert.equal(await reader.text(10), "new");
  assert.equal(reader.viewedStamp, 'W/"3-1001"');
});
