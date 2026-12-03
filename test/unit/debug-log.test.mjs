// 被吞掉的读取错误只在 YAN_DEBUG=1 时留一行；ENOENT 是正常的缺文件，不在这里报。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { debugWarn } = createRequire(import.meta.url)("../../server/debug.js");

test("YAN_DEBUG 未开时静默，开了才打一行", () => {
  const original = console.warn,
    before = process.env.YAN_DEBUG,
    lines = [];
  console.warn = line => lines.push(line);
  try {
    delete process.env.YAN_DEBUG;
    debugWarn("测试", new Error("不打印"));
    assert.equal(lines.length, 0);
    process.env.YAN_DEBUG = "1";
    debugWarn("测试", new Error("打印"));
    assert.equal(lines.length, 1);
    assert.match(lines[0], /测试/);
    assert.match(lines[0], /打印/);
  } finally {
    if (before === undefined) delete process.env.YAN_DEBUG;
    else process.env.YAN_DEBUG = before;
    console.warn = original;
  }
});
