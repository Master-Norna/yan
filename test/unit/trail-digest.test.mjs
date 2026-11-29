// 行迹摘要（src/14-chat-engine/00-history.js 的 settledDigest）的缓存：送出去的前文不再改写，
// 但「帮手断了」得重写——不会再有回报送到，不重写就此后每问都告诉模型「后台进行中」。
// 改动前 broken 只数 error / skipped，holdHelper 收成的 interrupted 不计入，本文件是红的。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { load } from "./harness.mjs";

test("帮手断了之后行迹摘要重写：不再写「后台进行中」，改为中辍等人续", () => {
  const f = load(["settledDigest"]);
  const step = { id: "s1", name: "delegate", title: "查三家框架", status: "running", result: "后台进行中", arguments: "{}" };
  const message = { steps: [step] };
  const running = f.settledDigest(message);
  assert.match(running, /后台进行中/);
  // holdHelper（90-delegate.js）：断了，等用户续
  step.status = "interrupted";
  step.result = "连接中断";
  const broken = f.settledDigest(message);
  assert.notEqual(broken, running, "断了要重写，不能沿用定格的那份");
  assert.match(broken, /中辍/);
  // 续上之后收工：恢复正常那一行
  step.status = "done";
  step.result = "3 步 · 12 秒";
  assert.match(f.settledDigest(message), /3 步 · 12 秒/);
});

test("后台随桥接重启而止之后行迹摘要也重写：摘要不再写着「进行中」", () => {
  const f = load(["settledDigest"]);
  const step = {
    id: "s2",
    name: "run_command",
    title: "起开发服务器",
    status: "done",
    effect: true,
    bg: { id: "bg1", key: "BOOT-1", state: "running" },
    result: "后台 bg1 · 进行中",
    arguments: "{}"
  };
  const message = { steps: [step] };
  const running = f.settledDigest(message);
  // settleBackground（15-tools/20-command.js）把签改成「随桥接重启而止」，步数没变
  step.bg.state = "lost";
  step.result = "后台 bg1 · 随桥接重启而止";
  const lost = f.settledDigest(message);
  assert.notEqual(lost, running, "候没了要重写，别让模型照着旧编号再开一条同号的");
  assert.match(lost, /随桥接重启而止/);
});

test("结果被挤出记录（evicted）也一样：同是不会再有回报的终态，摘要要重写", () => {
  // #100 起 settleBackground 会记一个 evicted：结束得久、记录留不住，结果丢了。与 lost 同属终态，
  // 只数 lost 的话这一路摘要仍写着「进行中」
  const f = load(["settledDigest"]);
  const step = {
    id: "s3",
    name: "run_command",
    title: "挂着的预览",
    status: "done",
    effect: true,
    bg: { id: "bg7", key: "BOOT-7", state: "running" },
    result: "后台 bg7 · 进行中",
    arguments: "{}"
  };
  const message = { steps: [step] };
  const running = f.settledDigest(message);
  step.bg.state = "evicted";
  step.result = "后台 bg7 · 结束得久，结果没能留住";
  const evicted = f.settledDigest(message);
  assert.notEqual(evicted, running, "结果没能留住也要重写，别让模型以为它还在跑");
  assert.match(evicted, /结果没能留住/);
});

test("待批步骤因停止或中断收束时，行迹摘要按实写「已止 / 已中断」，不误报「用户跳过」", () => {
  const f = load(["settleSteps", "settledDigest", "helperTrail"]);
  const pendingStop = { id: "c1", name: "run_command", title: "npm test", status: "pending", arguments: "{}" };
  const pendingDrop = { id: "c2", name: "mcp_config", title: "改 demo", status: "pending", arguments: "{}" };
  const declined = { id: "c3", name: "run_command", title: "rm -rf tmp", status: "skipped", skipped: true, result: "", arguments: "{}" };
  const keepDeclined = {
    id: "c4",
    name: "run_command",
    title: "git push",
    status: "skipped",
    skipped: true,
    result: "守未准 · 算力",
    arguments: "{}"
  };
  f.settleSteps({ steps: [pendingStop] }, "已止");
  f.settleSteps({ steps: [pendingDrop] }, "已中断");

  const stopDigest = f.settledDigest({ steps: [pendingStop] });
  assert.match(stopDigest, /→ 已止$/);
  assert.doesNotMatch(stopDigest, /用户跳过/);

  const dropDigest = f.settledDigest({ steps: [pendingDrop] });
  assert.match(dropDigest, /→ 已中断$/);
  assert.doesNotMatch(dropDigest, /用户跳过/);

  assert.match(f.settledDigest({ steps: [declined] }), /→ 用户跳过$/);
  assert.match(f.settledDigest({ steps: [keepDeclined] }), /→ 守未准 · 算力$/);

  const trail = f.helperTrail([
    {
      id: "d1",
      status: "stopped",
      result: "已止",
      sub: { task: "跑测试", content: "", steps: [pendingStop, pendingDrop, declined, keepDeclined] }
    }
  ]);
  assert.match(trail, /npm test → 已止/);
  assert.match(trail, /改 demo → 已中断/);
  assert.match(trail, /rm -rf tmp → 用户跳过/);
  assert.match(trail, /git push → 守未准 · 算力/);

  const EN = createRequire(import.meta.url)("../../i18n/en.js");
  globalThis.YAN_EN = EN;
  try {
    const en = load(["helperTrail"]);
    const enTrail = en.helperTrail([
      {
        id: "d1",
        status: "stopped",
        result: "已止",
        sub: { task: "run tests", content: "", steps: [pendingStop, pendingDrop, declined] }
      }
    ]);
    assert.match(enTrail, /npm test → Stopped/);
    assert.match(enTrail, /改 demo → Interrupted/);
    assert.match(enTrail, /rm -rf tmp → 用户跳过/);
  } finally {
    delete globalThis.YAN_EN;
  }
});
