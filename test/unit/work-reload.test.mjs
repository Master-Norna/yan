// 刷新后重读的判据：盘上真变了才重读；有草稿、借看的、diff 页签、文件已删都不动。
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const { workReloadWanted, workPathKey } = load(["workReloadWanted", "workPathKey"]);

const viewing = { same: true, own: "E:/proj/a.md", tab: { path: "E:/proj/a.md", diff: false } },
  row = (size, modifiedAt) => ({ size, modifiedAt }),
  at = size => new Map([[workPathKey("E:/proj/a.md"), row(size, "2026-12-08T01:00:00.000Z")]]),
  none = () => false;

test("大小或修改时刻变了才重读，都没变不动", () => {
  assert.equal(workReloadWanted(viewing, at(10), at(10), none), false);
  assert.equal(workReloadWanted(viewing, at(10), at(11), none), true);
  const later = new Map([[workPathKey("E:/proj/a.md"), row(10, "2026-12-08T02:00:00.000Z")]]);
  assert.equal(workReloadWanted(viewing, at(10), later, none), true);
});

test("有草稿、借看的、diff 页签都不重读", () => {
  assert.equal(
    workReloadWanted(viewing, at(10), at(20), () => true),
    false
  );
  assert.equal(workReloadWanted({ ...viewing, same: false, own: "" }, at(10), at(20), none), false);
  assert.equal(workReloadWanted({ ...viewing, tab: { ...viewing.tab, diff: true } }, at(10), at(20), none), false);
});

test("文件不在旧快照或新快照里（含已删）都不重读", () => {
  assert.equal(workReloadWanted(viewing, new Map(), at(20), none), false);
  assert.equal(workReloadWanted(viewing, at(10), new Map(), none), false);
});
