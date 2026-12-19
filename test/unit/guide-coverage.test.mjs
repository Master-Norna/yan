// 设置 → 文档：设置侧栏的每一栏都要在指南里有落脚处——要么有一篇同名的（id 相同），要么在下面显式列为「合述」。
// 新加一栏设置却忘了补文档，这条会红；决定合述时把它加进名单并写明在哪几篇里。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

// 通用：起步、键与手势、存储边界；个性化：键与手势、游目；工具：权限沙箱；文档：这一栏本身就是 GUIDE。
const COVERED_ELSEWHERE = ["general", "appearance", "tools", "guide"];

test("设置 → 文档：设置各栏都有对应的一篇，或明列在合述名单里", () => {
  const { SETTINGS_TABS, GUIDE } = load(["SETTINGS_TABS", "GUIDE"]);
  const ids = GUIDE.map(topic => topic.id);
  assert.equal(new Set(ids).size, ids.length, "GUIDE 里有重复的 id");
  const uncovered = Object.keys(SETTINGS_TABS).filter(tab => !ids.includes(tab) && !COVERED_ELSEWHERE.includes(tab));
  assert.deepEqual(uncovered, [], `这些设置栏在 GUIDE 里没有对应的一篇：${uncovered.join("、")}`);
});

test("设置 → 文档：每篇都有题名、提要、导语与至少一步", () => {
  const { GUIDE } = load(["GUIDE"]);
  for (const topic of GUIDE) {
    assert.ok(topic.id && topic.title && topic.lead && topic.summary, `篇目字段不全：${topic.id}`);
    assert.ok(Array.isArray(topic.steps) && topic.steps.length > 0, `篇目没有步骤：${topic.id}`);
    for (const step of topic.steps) assert.ok(step.h && step.body, `步骤字段不全：${topic.id} / ${step.h}`);
  }
});
