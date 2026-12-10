// 认不出型号的 Claude 按最老的办：不带 thinking（3.7 起才有），输出上限取 3.5 的 8192。
// 认成「无上限」（output = 0）等于把默认的 32000 原样发出去：真 3.5 Sonnet 只收 8192，选「高」档还带上 3.5 不认的思考预算，都是 400。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { anthropicRequest } = createRequire(import.meta.url)("../../server/model/anthropic.js");

const build = (model, reasoning_effort) =>
  anthropicRequest({
    model,
    messages: [{ role: "user", content: "你好" }],
    max_tokens: 32000,
    ...(reasoning_effort ? { reasoning_effort } : {})
  });

test("认不出型号的 Claude 按最老的办：8192、不带思考预算", () => {
  // 点号写法与中转别名：两条型号正则都认不出族名
  for (const model of ["claude-3.5-sonnet", "claude-2.1", "claude-instant-1.2"]) {
    const plain = build(model);
    assert.equal(plain.max_tokens, 8192, `${model} 的输出上限不能是默认的 32000`);
    assert.equal(plain.thinking, undefined, `${model} 默认档不该带 thinking`);
    const high = build(model, "high");
    assert.equal(high.max_tokens, 8192, `${model} 选「高」档时也不能超过 8192`);
    assert.equal(high.thinking, undefined, `${model} 不支持思考，选「高」档也不该带 thinking`);
    assert.equal(high.temperature, undefined, `${model} 没有思考预算，不该强行塞 temperature`);
    // 开了思考 temperature 只能是 1（不传）；没有思考照旧认用户的
    const warm = anthropicRequest({
      model,
      messages: [{ role: "user", content: "你好" }],
      max_tokens: 32000,
      reasoning_effort: "high",
      temperature: 0.5
    });
    assert.equal(warm.temperature, 0.5, `${model} 不带思考时 temperature 照用`);
  }
});

test("官方 ID 与点号写法落到同一口径", () => {
  const official = build("claude-3-5-sonnet-20241022");
  const dotted = build("claude-3.5-sonnet");
  assert.equal(official.max_tokens, 8192);
  assert.equal(official.thinking, undefined);
  assert.equal(dotted.max_tokens, official.max_tokens);
  const officialHigh = build("claude-3-5-sonnet-20241022", "high");
  const dottedHigh = build("claude-3.5-sonnet", "high");
  assert.deepEqual(dottedHigh.thinking, officialHigh.thinking, "带档位时也该与官方 ID 一样不带思考");
  assert.equal(dottedHigh.max_tokens, officialHigh.max_tokens);
});

test("认得出的型号照旧各按自己那一代", () => {
  const opus3 = build("claude-3-opus-20240229");
  assert.equal(opus3.max_tokens, 4096, "3.0 一代的上限是 4096");
  const sonnet45 = build("claude-sonnet-4-5", "high");
  assert.deepEqual(sonnet45.thinking, { type: "enabled", budget_tokens: 16384 }, "4.5 仍然走思考预算");
  assert.equal(sonnet45.max_tokens, 32000);
  const opus5 = build("claude-opus-5", "high");
  assert.deepEqual(opus5.thinking, { type: "adaptive", display: "summarized" }, "5 一代仍是 adaptive，思绪要明说才回");
  assert.equal(opus5.max_tokens, 32000, "4.6 起不收缩输出上限");
});
