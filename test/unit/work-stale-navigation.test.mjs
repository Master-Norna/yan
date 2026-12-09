import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./harness.mjs";

function comparison() {
  const disk = Promise.withResolvers(),
    started = Promise.withResolvers(),
    frames = [];
  const f = load([
    "work",
    "workDrafts",
    "workStaleExit",
    "workActivate",
    "openFileViewer",
    "setup: (read, show) => { askConfirm = async () => true; bridge = read; workRememberPosition = workPaint = workRenderEditor = () => {}; workShowEditorFrame = show; }"
  ]);
  const tabs = ["a.txt", "b.txt", "c.txt"].map(path => ({ path }));
  const draft = { text: "my draft", scope: { path: tabs[0].path } };
  f.work.open = true;
  f.work.tabs = tabs;
  f.work.active = 1;
  for (const tab of tabs) f.workDrafts.set(tab.path, tab === tabs[0] ? draft : {});
  f.setup(
    () => {
      started.resolve();
      return disk.promise;
    },
    tab => frames.push(tab.path)
  );
  return {
    active: () => f.work.tabs[f.work.active],
    activate: f.workActivate,
    borrow: () => f.openFileViewer({ file: "linked.txt" }, "", null, "stage"),
    tabs,
    frames,
    compare: () => f.workStaleExit(tabs[0], draft),
    started: started.promise,
    finish: () => disk.resolve({ text: "disk version" })
  };
}

test("comparison started from another tab can activate the draft tab when navigation did not change", async () => {
  const f = comparison(),
    pending = f.compare();
  await f.started;
  f.finish();
  await pending;
  assert.equal(f.active(), f.tabs[0]);
  assert.deepEqual(f.frames, ["a.txt"]);
});

test("late comparison leaves the newly selected tab in place", async () => {
  const f = comparison(),
    pending = f.compare();
  await f.started;
  f.activate(2);
  f.finish();
  await pending;
  assert.equal(f.active(), f.tabs[2]);
  assert.deepEqual(f.frames, []);
});

test("switching away and back invalidates comparison even when the original tab is active again", async () => {
  const f = comparison(),
    pending = f.compare();
  await f.started;
  f.activate(2);
  f.activate(1);
  f.finish();
  await pending;
  assert.equal(f.active(), f.tabs[1]);
  assert.deepEqual(f.frames, []);
});

test("late comparison does not replace a linked file opened within the same tab", async () => {
  const f = comparison(),
    pending = f.compare();
  await f.started;
  await f.borrow();
  assert.equal(f.active(), f.tabs[1], "borrowing a linked file keeps the current tab selected");
  f.finish();
  await pending;
  assert.equal(f.active(), f.tabs[1]);
  assert.deepEqual(f.frames, []);
});
