// ＋ 开新页时那一笔「光标交给搜索线」的认领：只该落到由这一趟开出来的那一页，并且过一会儿就作废。
// 原先它只是一枚布尔：建页回执被判成「后台开的」时不跟过去，认领就一直挂着，
// 等下一次任何空白页同步时被消费，把人正在打的字抢走（见报告 13）。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const fixture = () => load(["stageNewPageClaimFocus", "stageNewPageClaimTarget", "stageNewPageTakeFocus", "STAGE_NEWPAGE_CLAIM_MS"]);

test("认领落到自己那一页：别页同步时不抢", () => {
  const f = fixture();
  f.stageNewPageClaimFocus();
  f.stageNewPageClaimTarget("A");
  assert.equal(f.stageNewPageTakeFocus("B"), false, "别的空白页不该消费这一笔");
  assert.equal(f.stageNewPageTakeFocus("A"), true, "自己那一页仍然接得上光标");
});

test("消费过一次就没了：同一页再同步也不重复抢", () => {
  const f = fixture();
  f.stageNewPageClaimFocus();
  f.stageNewPageClaimTarget("A");
  assert.equal(f.stageNewPageTakeFocus("A"), true);
  assert.equal(f.stageNewPageTakeFocus("A"), false);
});

test("认领过期就作废，不再抢焦点", () => {
  const f = fixture();
  f.stageNewPageClaimFocus();
  f.stageNewPageClaimTarget("A");
  assert.equal(f.stageNewPageTakeFocus("A", Date.now() + f.STAGE_NEWPAGE_CLAIM_MS + 1), false);
});

test("建页失败或模型自己开页时不设这一笔", () => {
  const f = fixture();
  f.stageNewPageClaimFocus();
  f.stageNewPageClaimFocus(false);
  assert.equal(f.stageNewPageTakeFocus("A"), false);
});
