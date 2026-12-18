import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const wire = (...parts) => new Response(parts.map(part => `data: ${JSON.stringify(part)}\n\n`).join("") + "data: [DONE]\n\n");
const toolCall = id => ({
  choices: [{ delta: { tool_calls: [{ id, function: { name: "probe", arguments: "{}" } }] }, finish_reason: "tool_calls" }]
});
const final = { choices: [{ delta: { content: "做完了" }, finish_reason: "stop" }] };
const usage = tokens => ({ usage: { prompt_tokens: tokens, completion_tokens: 5, total_tokens: tokens + 5 } });

test("每轮发送前刷新估算，只有同轮的提示用量能替换它", async () => {
  const f = budgetFixture();
  const history = [{ role: "user", content: "查一下" }],
    profile = { id: "p", contextWindow: 100000 },
    conversation = { id: "c" },
    assistant = { id: "a", content: "" },
    replies = [wire(toolCall("one"), usage(18000)), wire(toolCall("two")), wire(final, usage(34000))],
    sizes = [],
    sent = [],
    overrides = { systemPrompt: "务必核对", tools: [{ function: { name: "probe" } }], head: 1, onSize: n => sizes.push(n) };
  f.install(
    (_, history, _signal, options) => {
      sent.push({ size: sizes.at(-1), history: structuredClone(history) });
      assert.equal(sizes.at(-1), f.requestSize(history, options), "发出请求时界面已拿到这一轮的估算");
      return replies.shift();
    },
    async steps => ({ outcomes: new Map(steps.map(step => [step.id, "字".repeat(7000)])), images: [] })
  );
  const first = f.requestSize(history, overrides);
  await f.runRounds(assistant, history, {
    profile,
    conversation,
    host: assistant,
    signal: new AbortController().signal,
    overrides,
    tally: f.newTally()
  });
  assert.equal(sent.length, 3);
  for (const turn of sent.slice(1))
    assert.equal(turn.size, 18000 + f.estimateTokens(turn.history.slice(1)), "纯追加沿用实测；中间一轮不报用量也不丢底数");
  assert.deepEqual(sizes, [first, 18000, sent[1].size, sent[2].size, 34000]);
  assert.equal(assistant.content.trim(), "做完了");
});

test("同轮因上下文溢出重发：上次失败流报的数不能当成重发的实测", async () => {
  const f = load([
    "readReply",
    `install: request => {
      document.documentElement.dataset.inkMotion = "off";
      saveStoreSoon = () => {};
      requestPatiently = request;
      keepInWindow = async (_profile, history, _signal, _overrides, options) => {
        if (!options.overflow) return false;
        history[0].content = '短';
        return true;
      };
    }`
  ]);
  const history = [{ role: "user", content: "字".repeat(4000) }],
    sizes = [],
    replies = [wire(usage(99999), { error: "maximum context length is 100000 tokens" }), wire(final)],
    overrides = { onSize: n => sizes.push(n) },
    assistant = { id: "a", content: "" };
  f.install(() => replies.shift());
  await f.readReply({ id: "p" }, history, new AbortController().signal, overrides, assistant);
  assert.deepEqual(sizes, [4004, 5]);
  assert.equal(assistant.usage, null);
});

test("撮要前文一次没成不挡溢出重发：compactHead 再试一次成功后一答只压一回", async () => {
  const f = load(["keepInWindow"]),
    signal = new AbortController().signal,
    history = [
      { role: "user", content: "问" },
      { role: "assistant", content: "答" }
    ],
    profile = { id: "p", contextWindow: 1 };
  let calls = 0;
  const overrides = {
    head: 1,
    compactHead: async () => {
      calls += 1;
      if (calls === 1) return false;
      history.splice(0, overrides.head, { role: "user", content: "前文摘要" }, { role: "assistant", content: "好" });
      overrides.head = 2;
      return true;
    }
  };
  assert.equal(await f.keepInWindow(profile, history, signal, overrides, {}), false, "首次撮要没成，本次请求照原样发");
  assert.equal(await f.keepInWindow(profile, history, signal, overrides, { overflow: true }), true, "接口回说放不下时再试一次应能成");
  assert.equal(calls, 2);
  assert.equal(await f.keepInWindow(profile, history, signal, overrides, { overflow: true }), false, "压过之后再调用不再重撮");
  assert.equal(calls, 2);
});

test("compactHead 抛错也不计作压过：下次仍可再试", async () => {
  const f = load(["keepInWindow"]),
    signal = new AbortController().signal,
    history = [
      { role: "user", content: "问" },
      { role: "assistant", content: "答" }
    ],
    profile = { id: "p", contextWindow: 1 };
  let calls = 0;
  const overrides = {
    head: 1,
    compactHead: async () => {
      calls += 1;
      if (calls === 1) throw Error("瞬时失败");
      return true;
    }
  };
  await assert.rejects(f.keepInWindow(profile, history, signal, overrides, {}), /瞬时失败/);
  assert.equal(await f.keepInWindow(profile, history, signal, overrides, { overflow: true }), true);
  assert.equal(calls, 2);
});

const image = { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } };
const imageCount = history => history.flatMap(m => (Array.isArray(m.content) ? m.content : [])).filter(p => p.type === "image_url").length;

function budgetFixture() {
  return load([
    "estimateTokens",
    "newTally",
    "requestSize",
    "runRounds",
    "readReply",
    "dropToolImages",
    `install: (request, runTools) => {
      document.documentElement.dataset.inkMotion = "off";
      saveStoreSoon = refreshSteps = spendTokens = renderQuota = () => {};
      requestPatiently = request;
      if (runTools) runSteps = runTools;
      PROMPTS.assistant = {
        toolImages: "工具画面", toolImagesStale: "画面已被取代", toolImagesBlind: "模型不收工具画面",
        imageBlind: "模型不收图片", imageRejected: "图片被拒收", fold: "撮要：{transcript}", folded: "接着做"
      };
    }`
  ]);
}

for (const [api, resultChars, expectedFolds] of [
  ["openai", 7000, 0],
  ["anthropic", 7000, 0],
  ["openai", 8500, 1]
]) {
  test(`${api} 四张旧工具图换成一张：${expectedFolds ? "实际过线仍撮要" : "不误撮要，按新历史记账"}`, async () => {
    const f = budgetFixture(),
      history = [{ role: "user", content: "字".repeat(6000) }],
      thought = { choices: [{ delta: { thinking_block: { thinking: "字".repeat(3000), signature: "签" } } }] },
      replies = [
        wire(toolCall("one"), usage(6000)),
        wire(...(api === "anthropic" ? [thought] : []), toolCall("two"), usage(19500)),
        wire(final)
      ],
      sent = [],
      sizes = [],
      tally = f.newTally(),
      assistant = { id: "a", content: "" },
      overrides = { head: 1, tools: [{ function: { name: "probe" } }], onSize: n => sizes.push(n) };
    let folds = 0,
      batch = 0;
    f.install(
      (_, history, _signal, options) => {
        if (!options.tools) {
          folds += 1;
          return wire(final);
        }
        sent.push({ history: structuredClone(history), size: sizes.at(-1) });
        return replies.shift();
      },
      async steps => ({
        outcomes: new Map(steps.map(step => [step.id, "字".repeat(resultChars)])),
        images: Array(++batch === 1 ? 4 : 1).fill(image.image_url.url)
      })
    );
    await f.runRounds(assistant, history, {
      profile: { id: "p", api, contextWindow: 32000 },
      conversation: { id: "c" },
      host: assistant,
      signal: new AbortController().signal,
      overrides,
      tally
    });
    assert.equal(folds, expectedFolds);
    if (expectedFolds) {
      assert.ok(sent[2].history.some(m => String(m.content).startsWith("［工作笔记］")));
      return;
    }
    assert.deepEqual(
      sent.map(turn => imageCount(turn.history)),
      [0, 4, 1]
    );
    assert.equal(sent[2].history[sent[1].history.length - 1].content, "画面已被取代");
    const estimated = f.requestSize(sent[2].history, { tools: overrides.tools });
    assert.ok(estimated < 24000 && 19500 + f.estimateTokens(sent[2].history.slice(sent[1].history.length)) >= 24000);
    assert.equal(sent[2].size, estimated);
    assert.ok(
      sent[2].history.every(m => !m.thinking_blocks),
      "旧图之后的签名思绪随同失效"
    );
    assert.equal(tally.usage.prompt_tokens, 6000 + 19500 + estimated);
  });
}

for (const [error, placeholder, staysBlind] of [
  ["This model does not support image input", "模型不收图片", true],
  ["Image size exceeds maximum", "图片被拒收", false]
]) {
  test(`去图重发：${error}，已计入底数的图被去掉后重新估算`, async () => {
    const f = budgetFixture(),
      history = [{ role: "user", content: [{ type: "text", text: "保留这句话" }, image] }],
      replies = [wire(final, usage(8000)), new Response(error, { status: 400 }), wire(final), wire(final)],
      sent = [],
      sizes = [],
      profile = { id: "p" },
      overrides = { onSize: n => sizes.push(n) },
      assistant = { id: "a", content: "" },
      signal = new AbortController().signal;
    f.install((_, history) => {
      sent.push({ history: structuredClone(history), size: sizes.at(-1) });
      return replies.shift();
    });
    await f.readReply(profile, history, signal, overrides, assistant);
    await f.readReply(profile, history, signal, overrides, assistant);
    assert.deepEqual(
      sent.map(turn => imageCount(turn.history)),
      [1, 1, 0]
    );
    assert.deepEqual(
      sent[2].history[0].content.map(part => part.text),
      ["保留这句话", placeholder]
    );
    assert.equal(sent[2].size, f.requestSize(sent[2].history, {}));
    const next = [{ role: "user", content: [image] }];
    await f.readReply(profile, next, signal, {}, assistant);
    assert.equal(imageCount(sent[3].history), staysBlind ? 0 : 1, "单张图片被拒不该影响下一答");
  });
}

test("已知不收图：先去掉新补的图再判撮要，未改过的实测前缀照用", async () => {
  const f = budgetFixture(),
    history = [{ role: "user", content: "查一下" }],
    profile = { id: "p", contextWindow: 32000 },
    assistant = { id: "a", content: "" },
    signal = new AbortController().signal,
    sizes = [],
    sent = [],
    overrides = { head: 1, tools: [{ function: { name: "probe" } }], onSize: n => sizes.push(n) };
  let folds = 0;
  f.install((_, history, _signal, options) => {
    if (!options.tools) {
      folds += 1;
      return wire(final);
    }
    sent.push({ history: structuredClone(history), size: sizes.at(-1) });
    return sent.length === 1 ? wire(toolCall("one"), usage(21000)) : wire(final);
  });
  await f.readReply(profile, history, signal, overrides, assistant);
  // 同一端点可在另一个作答里被判定为不收图；本答下一轮才读到这项判定。
  assert.ok(f.dropToolImages([{ role: "user", content: [image] }], profile, "This model does not support image input"));
  history.push(
    { role: "assistant", tool_calls: [{ id: "one", function: { name: "probe", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "one", content: "查好了" },
    { role: "user", content: Array(4).fill(image) }
  );
  await f.readReply(profile, history, signal, overrides, assistant);
  assert.equal(folds, 0);
  assert.equal(imageCount(sent[1].history), 0);
  assert.equal(sent[1].size, 21000 + f.estimateTokens(sent[1].history.slice(1)));
});
