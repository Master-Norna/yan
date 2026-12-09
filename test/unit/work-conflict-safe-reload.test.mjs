import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import createArchive from "../../server/work/archive.js";
import { load } from "./harness.mjs";

function fixture() {
  const calls = [];
  const f = load([
    "workStaleAction",
    "work",
    "workDrafts",
    `install: (preview, edit, notice, paint) => {
      askConfirm = async () => true;
      openFileViewer = (...args) => { viewerRevision++; return preview(...args); };
      workRenderEditor = edit;
      workPaintTabs = paint;
      workActivate = index => preview({ file: work.tabs[index].path });
      workRememberPosition = () => {};
      workRestorePosition = () => {};
      toast = notice;
    }`,
    "invalidateViewer: () => { viewerRevision++; }"
  ]);
  const preview = Promise.withResolvers();
  const started = Promise.withResolvers();
  const tab = { path: "/work/file.txt" };
  const draft = { text: "my unsaved edits" };
  Object.assign(f.work, { tabs: [tab], active: 0, open: true });
  f.workDrafts.set(tab.path, draft);
  f.install(
    source => {
      started.resolve();
      calls.push(["preview", source.file]);
      return preview.promise;
    },
    current => calls.push(["edit", current.path]),
    () => calls.push(["notice"]),
    () => calls.push(["paint"])
  );
  return { ...f, calls, preview, started, tab, draft };
}

test("save conflict: failed reload keeps the draft and restores edit mode", async () => {
  const f = fixture();
  const request = f.workStaleAction("load");
  await f.started.promise;
  f.preview.resolve(false);
  await request;
  assert.equal(f.workDrafts.get(f.tab.path), f.draft);
  assert.deepEqual(f.calls, [["preview", f.tab.path], ["edit", f.tab.path], ["notice"]]);
});

test("save conflict: only a successfully displayed disk version clears the draft", async () => {
  const f = fixture();
  const request = f.workStaleAction("load");
  await f.started.promise;
  assert.equal(f.workDrafts.get(f.tab.path), f.draft);
  f.preview.resolve(true);
  await request;
  assert.equal(f.workDrafts.has(f.tab.path), false);
  assert.deepEqual(f.calls, [["preview", f.tab.path], ["paint"]]);
});

test("save conflict: abandoned preview cannot discard the draft later", async () => {
  const f = fixture();
  const request = f.workStaleAction("load");
  await f.started.promise;
  f.invalidateViewer();
  f.preview.resolve(false);
  await request;
  assert.equal(f.workDrafts.get(f.tab.path), f.draft);
  assert.deepEqual(f.calls, [["preview", f.tab.path]]);
});

test("冲突弃稿：真实文件路由的零字节新版可载入，失败或二进制占位保留草稿", async t => {
  const root = await fs.mkdtemp(new URL("./.conflict-", import.meta.url)),
    route = createArchive({ archiveHome: () => root, playable: async (_req, file) => file })["GET /api/archive/file"],
    server = http.createServer((req, res) => {
      void route(req, res);
    }),
    fetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = fetch;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const [name, content, status, range, shown] of [
    ["empty.txt", "", 416, "bytes */0", /<pre class="file-viewer-code"><\/pre>/],
    ["empty.opaque", "", 416, "bytes */0", /<pre class="file-viewer-code"><\/pre>/],
    ["readable.opaque", "current disk text", 206, "bytes 0-16/17", /current disk text/],
    ["binary.opaque", "\0", 206, "bytes 0-0/1", null],
    ["missing.txt", null, 404, null, null],
    ["bad-range.txt", "a", 416, "bytes */1", null]
  ]) {
    await t.test(name, async t => {
      const file = path.join(root, name),
        tab = { path: file.split(path.sep).join("/") },
        draft = { text: "my unsaved edits" },
        replies = [],
        stage = {
          innerHTML: "",
          querySelector(selector) {
            return selector === "[data-viewer-unavailable]" && this.innerHTML.includes("data-viewer-unavailable") ? {} : null;
          }
        },
        f = load([
          "workStaleAction",
          "work",
          "workDrafts",
          `install: stage => {
            const prior = document.querySelector;
            document.querySelector = selector => selector === "#fileViewerStage" ? stage : selector.endsWith(".file-viewer-note") ? null : prior(selector);
            askConfirm = async () => true;
            showNow = setViewerSeal = renderEnhancements = workSyncViewerText = workPaintTabs = workRememberPosition = workRestorePosition = toast = () => {};
            workRenderEditor = () => { stage.innerHTML = "editor restored"; };
            return () => { document.querySelector = prior; };
          }`
        ]);
      if (content !== null) {
        await fs.writeFile(file, "before the conflict");
        await fs.writeFile(file, content);
      }
      t.after(f.install(stage));
      Object.assign(f.work, { tabs: [tab], active: 0, open: true });
      f.workDrafts.set(tab.path, draft);
      globalThis.fetch = async (url, options) => {
        const request = name === "bad-range.txt" && options.headers?.Range ? { ...options, headers: { Range: "bytes=1-" } } : options,
          response = await fetch(new URL(url, origin), request);
        replies.push([options.method || "GET", response.status, response.headers.get("content-range")]);
        return response;
      };
      await f.workStaleAction("load");
      assert.deepEqual(replies[0], ["HEAD", content === null ? 404 : 200, null]);
      assert.deepEqual(replies[1], ["GET", status, range]);
      assert.equal(f.workDrafts.get(tab.path), shown ? undefined : draft);
      if (shown) assert.match(stage.innerHTML, shown);
      else assert.equal(stage.innerHTML, "editor restored");
    });
  }
});
