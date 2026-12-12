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

// 报告的补充：-0 能被 JS 表示，却存不住——JSON.parse 之后 stringify 回来就是 0
test("-0 也算不能原样写回", () => {
  assert.equal(f.jsonNumbersExact('{"z": -0}'), false);
  assert.equal(f.jsonNumbersExact('{"z": 0}'), true);
  assert.equal(JSON.stringify(JSON.parse('{"z": -0}')), '{"z":0}', "往返确实把 -0 写成 0");
});
