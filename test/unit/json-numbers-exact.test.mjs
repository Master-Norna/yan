// 报告 23：Notebook 编辑把整份 JSON.parse 再 stringify，没动过的元数据 9007199254740993 会变成 …92。
// 动手之前先看原文里的数字能不能精确转成 JS 数；不能就只给源码编辑。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const f = load(["jsonNumbersExact"]);

test("大整数与转不回原样的小数都算不能精确表示", () => {
  assert.equal(f.jsonNumbersExact('{"big": 9007199254740993}'), false);
  assert.equal(f.jsonNumbersExact('{"safe": 9007199254740991}'), true);
  assert.equal(f.jsonNumbersExact('{"f": 1.5, "n": -2}'), true);
  assert.equal(f.jsonNumbersExact('{"f": 1.0}'), false);
  assert.equal(f.jsonNumbersExact('{"e": 1e3}'), false);
  // 字符串里的数字不动
  assert.equal(f.jsonNumbersExact('{"note": "9007199254740993", "f": 0.25}'), true);
});
