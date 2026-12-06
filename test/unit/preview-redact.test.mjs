// 预览的临时地址是凭据：调试日志里只留前缀，不写那 128 位编号；别的地址原样。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const createWorkPreview = createRequire(import.meta.url)("../../server/work/preview.js");

test("日志里的预览地址抹掉编号，其余地址原样", () => {
  const preview = createWorkPreview({ resolveWorkdir: () => "", storeRoot: () => "" });
  const id = "0123456789abcdef0123456789abcdef";
  assert.equal(preview.redactPath(`/work-preview/${id}/子页/页.html?v=2`), "/work-preview/<id>/子页/页.html?v=2");
  assert.equal(preview.redactPath(`/work-preview/${id}`), "/work-preview/<id>");
  assert.equal(preview.redactPath(`/work-preview/${id}?download=1`), "/work-preview/<id>?download=1");
  assert.equal(preview.redactPath("/work-preview/not-an-id/a.html"), "/work-preview/not-an-id/a.html");
  assert.equal(preview.redactPath("/api/chat"), "/api/chat");
  assert.equal(preview.redactPath(undefined), "");
});
