// ＋ 开新页时那一笔「光标交给搜索线」的认领：只该落到由这一趟开出来的那一页，并且过一会儿就作废。
// 原先它只是一枚布尔：建页回执被判成「后台开的」时不跟过去，认领就一直挂着，
// 等下一次任何空白页同步时被消费，把人正在打的字抢走（见报告 13）。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const fixture = () => load(["stageNewPageClaimFocus", "stageNewPageClaimTarget", "stageNewPageTakeFocus", "STAGE_NEWPAGE_CLAIM_MS"]);

test("认领落到自己那一页：别页同步时不抢", () => {
  const f = fixture();
  const claim = f.stageNewPageClaimFocus();
  f.stageNewPageClaimTarget(claim, "A");
  assert.equal(f.stageNewPageTakeFocus("B"), false, "别的空白页不该消费这一笔");
  assert.equal(f.stageNewPageTakeFocus("A"), true, "自己那一页仍然接得上光标");
});

test("消费过一次就没了：同一页再同步也不重复抢", () => {
  const f = fixture();
  const claim = f.stageNewPageClaimFocus();
  f.stageNewPageClaimTarget(claim, "A");
  assert.equal(f.stageNewPageTakeFocus("A"), true);
  assert.equal(f.stageNewPageTakeFocus("A"), false);
});

test("认领过期就作废，不再抢焦点", () => {
  const f = fixture();
  const claim = f.stageNewPageClaimFocus();
  f.stageNewPageClaimTarget(claim, "A");
  assert.equal(f.stageNewPageTakeFocus("A", Date.now() + f.STAGE_NEWPAGE_CLAIM_MS + 1), false);
});

test("建页失败或模型自己开页时不设这一笔", () => {
  const f = fixture();
  const claim = f.stageNewPageClaimFocus();
  f.stageNewPageClaimTarget(claim, "");
  assert.equal(f.stageNewPageTakeFocus("A"), false);
});

test("建页回执未到：任何先同步的空白页都不能接光标", () => {
  const f = fixture();
  const claim = f.stageNewPageClaimFocus();
  assert.equal(f.stageNewPageTakeFocus("B"), false);
  f.stageNewPageClaimTarget(claim, "A");
  assert.equal(f.stageNewPageTakeFocus("A"), true);
});

test("连续两次新建：前一趟回执不能绑定或清掉后一趟", () => {
  const f = fixture();
  const first = f.stageNewPageClaimFocus();
  const second = f.stageNewPageClaimFocus();
  f.stageNewPageClaimTarget(first, "A");
  assert.equal(f.stageNewPageTakeFocus("A"), false);
  f.stageNewPageClaimTarget(first, "");
  f.stageNewPageClaimTarget(second, "B");
  assert.equal(f.stageNewPageTakeFocus("B"), true);
});

test("目标页已画好才收到回执：当场交光标，不等再同步", () => {
  const f = load(["document", "stage", "stageNewPageClaimFocus", "stageNewPageClaimTarget", "stageNewPageSync"]);
  const querySelector = f.document.querySelector;
  let focused = 0;
  const input = { value: "", focus: () => focused++ };
  f.document.querySelector = selector => (selector === "#stageNewQuery" ? input : querySelector(selector));
  try {
    f.stage.tabs.set("A", { url: "about:blank" });
    const claim = f.stageNewPageClaimFocus();
    f.stageNewPageSync("A");
    assert.equal(focused, 0);
    f.stageNewPageClaimTarget(claim, "A");
    assert.equal(focused, 1);
    f.stageNewPageSync("A");
    assert.equal(focused, 1);
  } finally {
    f.document.querySelector = querySelector;
  }
});
