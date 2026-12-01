import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

// 一类的正文超过单次工具结果上限（TOOL_RESULT_CHARS）时，不必先去设置里拆开：
// recall 按类先列标题、再给尽量多的几条完整正文；按标题逐条取，读齐每一条就能整类改写。
// 旧行为只按类给正文，超出一行都收不到，也永远算「没读过」（2026-12-01 改）。
const LONG = 30000;
const bigCategory = () => ["一", "二", "三"].map((name, i) => `【第${name}条】\n${i}${"甲".repeat(LONG)}`).join("\n");

function page() {
  return load([
    "TOOLS",
    "store",
    "memoryReadEnough",
    "mergeMemoryToken",
    `setup: text => {
      store.settings.memoryEnabled = true;
      store.memory.items = [{ id: "m1", category: "长类", text, updatedAt: "2026-12-01T00:00:00.000Z" }];
      saveStore = () => {};
      saveStoreSoon = () => {};
      refreshMemorySettings = () => {};
      notePendingMemory = () => {};
      takeMemoryClash = () => null;
      flushConfig = async () => true;
    }`
  ]);
}

test("一类超过上限时 recall 给标题与能放下的几条，读齐每一条即可改写", async () => {
  const f = page();
  f.setup(bigCategory());
  const conversation = { id: "c1", messages: [] },
    memory = new Map(),
    // 每批一个 memoryUpdates，结算时并进本答的已读凭据（同 00-registry.js 的 runSteps）
    recall = args => {
      const memoryUpdates = new Map(),
        out = f.TOOLS.get("recall").run({ id: "s1", name: "recall" }, args, { conversation, memory, memoryUpdates });
      for (const [category, token] of memoryUpdates) memory.set(category, f.mergeMemoryToken(memory.get(category), token));
      return out;
    },
    rewrite = async text => {
      const memoryUpdates = new Map(),
        out = await f.TOOLS.get("remember").run(
          { id: "s2", name: "remember" },
          { category: "长类", text },
          { conversation, memory, memoryUpdates }
        );
      for (const [category, token] of memoryUpdates) memory.set(category, f.mergeMemoryToken(memory.get(category), token));
      return out;
    };
  const item = () => f.store.memory.items[0];

  const whole = recall({ category: "长类" });
  assert.equal(whole.ok, true);
  assert.match(whole.content, /共 3 条/);
  assert.match(whole.content, /· 第一条/);
  assert.match(whole.content, /· 第三条/);
  assert.match(whole.content, /余下 2 条未给出/);
  assert.equal(whole.display, "1/3 条");
  assert.equal(f.memoryReadEnough(item(), memory.get("长类")), false, "只给了一条，不算读全");

  // 只读了一条就想整类改：拒写，并把最新内容交回
  const early = await rewrite("【新】\n改过了");
  assert.equal(early.ok, false);
  assert.match(early.content, /尚未读完/);

  // 按标题逐条补齐；两批的凭据要并起来，后一批不能盖掉前一批
  recall({ category: "长类", title: "第二条" });
  recall({ category: "长类", title: "第三条" });
  assert.equal(f.memoryReadEnough(item(), memory.get("长类")), true, "三条都读过之后才算读全");

  const done = await rewrite("【新】\n改过了");
  assert.equal(done.ok, true);
  assert.equal(item().text, "【新】\n改过了");
});

test("别处改过就读不全，仍交回最新内容重写", async () => {
  const f = page();
  f.setup(bigCategory());
  const conversation = { id: "c1", messages: [] },
    memory = new Map(),
    recall = args => {
      const memoryUpdates = new Map(),
        out = f.TOOLS.get("recall").run({ id: "s1", name: "recall" }, args, { conversation, memory, memoryUpdates });
      for (const [category, token] of memoryUpdates) memory.set(category, f.mergeMemoryToken(memory.get(category), token));
      return out;
    };
  recall({ category: "长类" });
  recall({ category: "长类", title: "第二条" });
  recall({ category: "长类", title: "第三条" });
  // 第三批的凭据若照原样覆盖，前两批的条目就丢了——这里正是合并该保住的
  assert.equal(f.memoryReadEnough(f.store.memory.items[0], memory.get("长类")), true, "三次翻完即读全");

  f.store.memory.items[0].text = f.store.memory.items[0].text.replace("【第三条】", "【第三条】\n别处加的");
  assert.equal(f.memoryReadEnough(f.store.memory.items[0], memory.get("长类")), false, "读入之后改过即不再算读过");
});

test("凭据合并：整类的版本胜过按条记的，两份按条的取并集", () => {
  const f = page();
  f.setup(bigCategory());
  const item = f.store.memory.items[0],
    whole = JSON.stringify([item.id, item.text, item.updatedAt]),
    part = JSON.stringify({ entries: [[item.id, "第一条", "x"]] }),
    other = JSON.stringify({ entries: [[item.id, "第二条", "y"]] });
  assert.equal(f.mergeMemoryToken(undefined, part), part);
  assert.equal(f.mergeMemoryToken(part, undefined), part);
  assert.equal(f.mergeMemoryToken(whole, part), whole, "整类读过的不必再记按条的");
  assert.equal(f.mergeMemoryToken(part, whole), whole);
  assert.equal(
    f.mergeMemoryToken(part, other),
    JSON.stringify({
      entries: [
        [item.id, "第一条", "x"],
        [item.id, "第二条", "y"]
      ]
    })
  );
  // 上一批没读过的旧凭据（解析不了）不该赖着，以新的为准
  assert.equal(f.mergeMemoryToken("坏值", part), part);
});
