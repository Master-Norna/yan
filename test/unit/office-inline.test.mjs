import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const { officeInlineValues } = load(["officeInlineValues"]);

test("相邻同样式的 Word run 分回原节点，回改与 Unicode 字符不丢失", () => {
  assert.deepEqual(officeInlineValues([0, 2], ["原", "只读", "文字"], "实验六"), ["实", "验六"]);
  assert.deepEqual(officeInlineValues([0, 2], ["原", "只读", "文字"], "原文字"), ["原", "文字"]);
  assert.deepEqual(officeInlineValues([0, 2], ["原", "只读", "文字"], "😀好"), ["😀", "好"]);
  assert.deepEqual(officeInlineValues([0, 2], ["原", "只读", "文字"], ""), ["", ""]);
});
