import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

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
