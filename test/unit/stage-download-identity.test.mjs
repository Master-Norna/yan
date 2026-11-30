import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("同名下载无法唯一归属时不覆盖既有下载记录", () => {
  const f = load(["stage", "stageNoteDownload"]),
    entry = guid => ({ guid, name: "report.pdf", state: "completed", at: Date.now() });
  f.stage.downloads = [entry("a"), entry("b")];
  f.stageNoteDownload("report.pdf", "/tmp/report.pdf");
  assert.equal(f.stage.downloads.length, 3);
  assert.equal(f.stage.downloads[0].path, "/tmp/report.pdf");
  assert.ok(f.stage.downloads.slice(1).every(item => !item.path));
});

test("唯一近期同名下载可补保存路径", () => {
  const f = load(["stage", "stageNoteDownload"]);
  f.stage.downloads = [{ guid: "a", name: "report.pdf", state: "completed", at: Date.now() }];
  f.stageNoteDownload("report.pdf", "/tmp/report.pdf");
  assert.equal(f.stage.downloads.length, 1);
  assert.equal(f.stage.downloads[0].path, "/tmp/report.pdf");
});
