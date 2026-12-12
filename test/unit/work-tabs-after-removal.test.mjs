// 报告 11：删掉多张页签所在的目录后，当前签要按对象重新定位——不能拿旧下标与逐渐变短的新数组比，
// 否则前面删掉第二张时漏减一次，画面停到另一张上（保存快捷键也就存错了稿）。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const f = load(["workTabsAfterRemoval"]);
const tabs = () => [{ path: "/dir/x" }, { path: "/dir/y" }, { path: "/keep" }, { path: "/other" }];
const inDir = tab => tab.path.startsWith("/dir/");

test("当前签在两张被删的后面：落到接替它的那一张，不是下一张", () => {
  const { tabs: kept, removed, index } = f.workTabsAfterRemoval(tabs(), 2, inDir);
  assert.deepEqual(
    kept.map(tab => tab.path),
    ["/keep", "/other"]
  );
  assert.equal(removed, false);
  assert.equal(index, 0);
  assert.equal(kept[index].path, "/keep");
});

test("当前签在中间、恰好也被删：落到原来位置上的下一张", () => {
  assert.deepEqual(f.workTabsAfterRemoval(tabs(), 1, inDir), {
    tabs: [{ path: "/keep" }, { path: "/other" }],
    removed: true,
    index: 0
  });
  // 删的是最后一张之前的那张：落到末尾
  assert.equal(f.workTabsAfterRemoval(tabs(), 3, tab => tab.path === "/keep").index, 2);
});

test("当前签在末尾、被删与没被删，以及全部删空", () => {
  assert.equal(f.workTabsAfterRemoval(tabs(), 3, inDir).index, 1);
  assert.equal(f.workTabsAfterRemoval(tabs(), 2, tab => tab.path === "/other").index, 2);
  assert.deepEqual(
    f.workTabsAfterRemoval(tabs(), 2, () => true),
    { tabs: [], removed: true, index: -1 }
  );
  // 本来就没有当前签：留下的多张也不硬点一张
  assert.equal(f.workTabsAfterRemoval(tabs(), -1, inDir).index, -1);
});
