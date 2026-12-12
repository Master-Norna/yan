import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("删除请求带上确认时的那一类：夹与件分开，供桥接核对", async () => {
  const requests = [];
  const f = load([
    "removeArchiveItem",
    "setup: (confirm, request) => { archiveDirs = [{ path: 'folder', name: 'folder' }]; archiveEntries = [{ path: 'a.txt', name: 'a.txt' }]; archiveDir = () => 'root'; askConfirm = confirm; bridge = request; refreshArchive = async () => {}; toast = () => {}; }",
    "scope: () => { bootstrap.store = 'same'; }"
  ]);
  f.setup(
    async () => true,
    async (route, body) => requests.push({ route, ...body })
  );
  f.scope();
  await f.removeArchiveItem("folder");
  await f.removeArchiveItem("a.txt");
  assert.deepEqual(
    requests.map(({ path, kind }) => [path, kind]),
    [
      ["folder", "dir"],
      ["a.txt", "file"]
    ]
  );
});

test("工作区删除按选中那一类请求：暂时的旧下标与确认框所说的是同一件", async () => {
  const requests = [];
  const f = load([
    "workDeletePath",
    "setup: (confirm, request) => { work.root = 'E:/工作'; work.tabs = []; work.active = -1; workCloseViewer = () => {}; workRefresh = async () => {}; askConfirm = confirm; bridge = request; toast = () => {}; }"
  ]);
  f.setup(
    async ask => {
      assert.match(ask.title, /删除文件「report 」/);
      return true;
    },
    async (route, body) => requests.push({ route, ...body })
  );
  await f.workDeletePath("E:/工作/report ", false);
  assert.deepEqual(
    requests.map(({ path, kind }) => [path, kind]),
    [["E:/工作/report ", "file"]]
  );
});

test("删除夹确认不假称空夹，换根后不执行旧删除", async () => {
  const f = load([
    "removeArchiveItem",
    "setup: (confirm, request) => { archiveDirs = [{ path: 'folder', name: 'folder' }]; archiveEntries = []; archiveDir = () => 'root'; askConfirm = confirm; bridge = request; }",
    "moveRoot: () => { bootstrap.store = {}; }"
  ]);
  let asked = false,
    requests = 0;
  f.setup(
    async ask => {
      asked = true;
      assert.match(ask.body, /全部内容（含隐藏项）/);
      f.moveRoot();
      return true;
    },
    () => {
      requests++;
      throw Error("不应删除");
    }
  );
  await f.removeArchiveItem("folder");
  assert.equal(asked, true);
  assert.equal(requests, 0);
});
