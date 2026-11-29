// 文件名里的时刻按本地时区：toISOString 是 UTC，东八区 00:00–08:00 会写成前一天。
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("文件名里的时刻用本地字段，形状与 toISOString 一致但没有时区", () => {
  const { localISO } = load(["localISO"]);
  assert.equal(localISO(new Date(2026, 10, 29, 7, 30, 5)), "2026-11-29T07:30:05");
  assert.equal(localISO(new Date(2026, 0, 2, 0, 0, 0)), "2026-01-02T00:00:00");
  // 备份取前 10 位、粘贴图片取去掉年份的 12 位
  assert.equal(localISO(new Date(2026, 10, 29, 7, 30, 5)).slice(0, 10), "2026-11-29");
  assert.equal(
    localISO(new Date(2026, 10, 29, 7, 30, 5))
      .replace(/[-:T]/g, "")
      .slice(4),
    "1129073005"
  );
});
