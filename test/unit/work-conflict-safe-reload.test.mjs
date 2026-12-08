import test from "node:test";
import assert from "node:assert/strict";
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

test("disk viewer distinguishes a real read from an inaccessible or unsupported extensionless file", async t => {
  const f = load([
    "openFileViewer",
    `installReader: (reader, stage) => {
      const prior = document.querySelector;
      document.querySelector = selector => selector === "#fileViewerStage" ? stage : selector.endsWith(".file-viewer-note") ? null : prior(selector);
      viewerReader = reader;
      showNow = setViewerSeal = placeViewer = renderEnhancements = workSyncViewerText = () => {};
      return () => { document.querySelector = prior; };
    }`
  ]);
  const stage = {
    innerHTML: "",
    querySelector(selector) {
      return selector === "[data-viewer-unavailable]" && this.innerHTML.includes("data-viewer-unavailable") ? {} : null;
    }
  };
  const restore = f.installReader(
    async ({ file }) => ({
      async text() {
        if (file.endsWith("unreadable")) throw Error("disk offline");
        return file.endsWith("binary") ? "\0" : "current disk text";
      }
    }),
    stage
  );
  t.after(restore);
  assert.equal(await f.openFileViewer({ file: "/work/opaque-unreadable" }, "", null, "stage"), undefined);
  assert.match(stage.innerHTML, /disk offline/);
  assert.equal(await f.openFileViewer({ file: "/work/opaque-binary" }, "", null, "stage"), false);
  assert.equal(await f.openFileViewer({ file: "/work/opaque-readable" }, "", null, "stage"), true);
  assert.match(stage.innerHTML, /current disk text/);
});
