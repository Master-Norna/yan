import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("撮要长段保留首尾并注明中间省略，短段原样", () => {
  const { compactClip } = load(["compactClip"]);
  assert.equal(compactClip("短句"), "短句");
  const long = "原始要求" + "中".repeat(7000) + "最终结论与待办";
  const clipped = compactClip(long);
  assert.ok(clipped.startsWith("原始要求"));
  assert.ok(clipped.endsWith("最终结论与待办"));
  assert.match(clipped, /中间 \d+ 字略/);
  assert.ok(clipped.length < long.length);
});
