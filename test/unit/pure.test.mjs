// 纯函数：工具参数救治、流式分段、diff 计数、汉字数字、余墨、思考档位、只读指令、输出裁行……
// 只跑本文件：node --test test/unit/pure.test.mjs；全量单测用 npm run unit，npm test 还会跑端到端。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./harness.mjs";

// 图表 option 的修补跑在交互预览的 iframe 里（preview-runtime.js），那一段是纯函数：单独取出来测
const runtime = readFileSync(new URL("../../web/preview-runtime.js", import.meta.url), "utf8");
const repairEchartsOption = new Function(
  `${runtime.match(/ {2}function repairEchartsOption[\s\S]*?\r?\n {2}\}\r?\n/)[0]}; return repairEchartsOption;`
)();

const f = load([
  "parseToolArguments",
  "normalizeToolArguments",
  "normalizeArguments",
  "repairTruncatedJson",
  "stableCut",
  "diffCounts",
  "chineseNumber",
  "parseTokenLimit",
  "formatTokens",
  "nearestReasoning",
  "reasoningChoices",
  "reasoningFields",
  "parseReasoningLevels",
  "finishFault",
  "reasoningProbed",
  "learnReasoningLevels",
  "contextOverflow",
  "learnContextWindow",
  "describeResponseError",
  "isReadOnlyCommand",
  "clampLines",
  "normalizeDraft",
  "reasoningLive",
  "estimateText",
  "legacyVizHtml",
  "titleFrom",
  "quotedText",
  "limitLabel",
  "trailGroups",
  "anthropicLike",
  "PROMPTS",
  "mergeConfig3",
  "looksLikeMermaid",
  "liftBareHtml",
  "dropStaleThoughts",
  "rememberSentHistory"
]);
// 各家接口的适配在桥接里（server/model/）
const { createRequire: requireFrom } = await import("node:module");
Object.assign(f, requireFrom(import.meta.url)("../../server/model/anthropic.js"));
const { upstreamError } = requireFrom(import.meta.url)("../../server/model/index.js");
const openaiProvider = requireFrom(import.meta.url)("../../server/model/openai.js");
// 工具的 schema 在 prompts/tools.js 里（挂在 window.YAN_PROMPTS 上）；这里把它接进来，参数归位才有 schema 可查
const { createRequire } = await import("node:module");
const req = createRequire(import.meta.url);
{
  const src = (await import("node:fs")).readFileSync(req.resolve("../../prompts/tools.js"), "utf8");
  const win = { YAN_PROMPTS: {} };
  new Function("window", src)(win);
  Object.assign(f.PROMPTS, win.YAN_PROMPTS);
}

test("parseToolArguments：正常 JSON、空串、围栏、尾逗号、二次编码", () => {
  assert.deepEqual(f.parseToolArguments('{"path":"a.js"}'), { ok: true, args: { path: "a.js" } });
  assert.deepEqual(f.parseToolArguments(""), { ok: true, args: {} });
  assert.deepEqual(f.parseToolArguments('```json\n{"path":"a.js"}\n```').args, { path: "a.js" });
  assert.deepEqual(f.parseToolArguments('{"path":"a.js",}').args, { path: "a.js" });
  // 去尾逗号只动字符串外头的：正文里的「,]」「,}」原样留着
  assert.deepEqual(f.parseToolArguments('{"path":"a.js","content":"x = [1,]; y = {a,}",}').args, {
    path: "a.js",
    content: "x = [1,]; y = {a,}"
  });
  assert.deepEqual(f.parseToolArguments(JSON.stringify('{"path":"a.js"}')).args, { path: "a.js" });
  assert.deepEqual(f.parseToolArguments("[1,2]").args, { questions: [1, 2] });
});
test("parseToolArguments：截断的 JSON 能救则救，并打上 truncated", () => {
  const r = f.parseToolArguments('{"path":"a.js","content":"abc');
  assert.equal(r.ok, true);
  assert.equal(r.truncated, true);
  assert.equal(r.args.path, "a.js");
  const bad = f.parseToolArguments("not json at all");
  assert.equal(bad.ok, false);
  assert.match(bad.error, /JSON/);
});
test("repairTruncatedJson：先补括号，再退到最后一个安全逗号", () => {
  assert.deepEqual(f.repairTruncatedJson('{"a":1,"b":[1,2'), ['{"a":1,"b":[1,2]}', '{"a":1,"b":[1]}']);
  assert.deepEqual(f.repairTruncatedJson('{"a":1}'), []);
});
test("normalizeToolArguments：别名归位、类型理顺、缺必填才报", () => {
  const { args, problems } = f.normalizeToolArguments("edit_file", {
    file_path: "a.js",
    old_string: "x",
    new_string: "y",
    replace_all: "true"
  });
  assert.deepEqual(problems, []);
  assert.equal(args.path, "a.js");
  assert.equal(args.old, "x");
  assert.equal(args.new, "y");
  assert.equal(args.replace_all, true);
  assert.deepEqual(f.normalizeToolArguments("write_file", { content: "x" }).problems, ["缺少必填参数 path"]);
  // ask_user 把单题摊在顶层：包成一项
  const ask = f.normalizeToolArguments("ask_user", { question: "哪种？", options: ["甲", "乙"] }).args;
  assert.equal(ask.questions.length, 1);
  assert.equal(ask.questions[0].question, "哪种？");
  // 带默认值的必填（Playwright MCP 截图的 scale）：没给就照默认填，不报缺
  const shot = {
    type: "object",
    properties: { fullPage: { type: "boolean" }, scale: { type: "string", default: "css" } },
    required: ["scale"]
  };
  assert.deepEqual(f.normalizeArguments(shot, { fullPage: true }), { args: { fullPage: true, scale: "css" }, problems: [] });
});
test("stableCut：在最后一个空行切，不切进未闭合的代码围栏或列表中间", () => {
  assert.equal(f.stableCut("a\n\nb\n\nc"), 4);
  assert.equal(f.stableCut("a\n\n```js\nx\n\ny"), 1);
  assert.equal(f.stableCut("- a\n\n- b"), 0);
  assert.equal(f.stableCut("abc"), 0);
  // ````markdown 里嵌着 ```bash：内层的围栏行不算把外层合上
  assert.equal(f.stableCut("````md\n```bash\nx\n\ny\n```\n\nz"), 0);
  assert.equal(f.stableCut("````md\n```bash\nx\n```\n````\n\nz"), 25);
  // 裸写的交互内容：脚本里的空行不切；以标签收尾的一段，下一段还是标签（或还没来）就不切，不把一段 HTML 分成两半
  assert.equal(f.stableCut("a\n\n<script>\nx\n\ny"), 1);
  assert.equal(f.stableCut('a\n\n<div id="c"></div>\n\n<script>x</script>'), 1);
  assert.equal(f.stableCut('a\n\n<div id="c"></div>\n\n'), 1);
  assert.equal(f.stableCut('a\n\n<div id="c"></div>\n\nb'), 21);
});
test("diffCounts：新建全算增、删除全算减、其余按最长公共子序列", () => {
  assert.deepEqual(f.diffCounts("", "a\nb"), { added: 2, removed: 0 });
  assert.deepEqual(f.diffCounts("a\nb", ""), { added: 0, removed: 2 });
  assert.deepEqual(f.diffCounts("a\nb\nc", "a\nx\nc"), { added: 1, removed: 1 });
  assert.deepEqual(f.diffCounts("a", "a"), { added: 0, removed: 0 });
  // 末尾的换行不算多一行：删掉一段以换行收尾的，是删了两行不是三行
  assert.deepEqual(f.diffCounts("foo\nbar\n", ""), { added: 0, removed: 2 });
  assert.deepEqual(f.diffCounts("a\n", "b"), { added: 1, removed: 1 });
});
test("chineseNumber：一、两问、十二、二十三，过百回退阿拉伯数字", () => {
  assert.equal(f.chineseNumber(1), "一");
  assert.equal(f.chineseNumber(2, true), "两");
  assert.equal(f.chineseNumber(10), "十");
  assert.equal(f.chineseNumber(12), "十二");
  assert.equal(f.chineseNumber(23), "二十三");
  assert.equal(f.chineseNumber(100), "100");
});
test("parseTokenLimit / formatTokens：k、m、e 三档，非法为 null", () => {
  assert.equal(f.parseTokenLimit("100"), 100000);
  assert.equal(f.parseTokenLimit("1.5m"), 1500000);
  assert.equal(f.parseTokenLimit("2e"), 200000000);
  assert.equal(f.parseTokenLimit("abc"), null);
  assert.equal(f.parseTokenLimit("0"), null);
  assert.equal(f.formatTokens(999), "999");
  assert.equal(f.formatTokens(1234), "1.2k");
  assert.equal(f.formatTokens(123456), "123k");
  assert.equal(f.formatTokens(2500000), "2.5m");
});
test("nearestReasoning：认的原样用，不认取最近的一档，同样近取高的", () => {
  const p = { reasoningLevels: "low, medium, xhigh" };
  assert.equal(f.nearestReasoning(p, "medium"), "medium");
  assert.equal(f.nearestReasoning(p, "high"), "xhigh");
  assert.equal(f.nearestReasoning(p, "minimal"), "low");
  assert.equal(f.nearestReasoning({}, "xhigh"), "max");
  assert.equal(f.nearestReasoning({}, "high"), "high");
  // 旧版菜单上的「关」：按「默认」看
  assert.equal(f.nearestReasoning(p, "off"), "");
  assert.equal(f.reasoningChoices({}).join(), ",low,medium,high,max");
  assert.deepEqual(f.reasoningFields({ baseUrl: "https://example.com/v1" }, "off"), {});
  // 探过是 none：不认思考档位，菜单只剩「默认」，选了什么都不带字段
  const none = { reasoningLevels: "none", baseUrl: "https://example.com/v1" };
  assert.equal(f.reasoningChoices(none).join(), "");
  assert.equal(f.nearestReasoning(none, "high"), "");
  assert.deepEqual(f.reasoningFields(none, "high"), {});
});
test("finishFault：stop、调工具与各家别名是正常收尾；length 与 abort、error 之类是半途被掐，拦下的另说", () => {
  for (const reason of ["", null, undefined, "stop", "tool_calls", "end_turn"]) assert.equal(f.finishFault(reason), null);
  assert.match(f.finishFault("length").message, /输出长度上限/);
  assert.equal(f.finishFault("length").finish, "length");
  for (const reason of ["abort", "error", "content_filter"]) assert.match(f.finishFault(reason).message, new RegExp(reason));
  assert.match(f.finishFault("content_filter").message, /拦下/);
  assert.match(f.finishFault("refusal").message, /拦下/);
});
test("parseReasoningLevels：报错里列的几档由低到高排；不提档位的报错、只提一档的都给空", () => {
  assert.deepEqual(f.parseReasoningLevels("Invalid value: 'probe'. Supported values are: 'high', 'low', and 'medium'.", "probe"), [
    "low",
    "medium",
    "high"
  ]);
  assert.deepEqual(f.parseReasoningLevels("Unrecognized request argument supplied: reasoning_effort", "probe"), []);
  assert.deepEqual(f.parseReasoningLevels("Invalid value: 'probe'. Supported values are: 'high'.", "probe"), []);
  assert.deepEqual(f.parseReasoningLevels("rate limited", "probe"), []);
});
test("learnReasoningLevels：从报错里认出接口支持的几档，被拒的那档不算", () => {
  const p = { id: "p", model: "m", baseUrl: "https://x/v1", reasoningLevels: "" };
  assert.equal(f.learnReasoningLevels(p, "Invalid value: 'high'. Supported values are: 'low', 'medium', and 'xhigh'.", "high"), true);
  assert.equal(p.reasoningLevels, "low, medium, xhigh");
  assert.equal(f.learnReasoningLevels(p, "rate limited", "high"), false);
  // 从报错里学到的就是这个身份的定论，之后不再探
  assert.equal(f.reasoningProbed(p), true);
  // 旧版只有档位没有标记的：当手填的，绑在当前身份上
  const old = { model: "m", baseUrl: "https://x/v1", reasoningLevels: "low, high" };
  assert.equal(f.reasoningProbed(old), true);
  assert.equal(old.reasoningProbed, "manual|openai|https://x/v1|m");
});
test("isReadOnlyCommand：开发与系统检查免确认，只放行纯展示管道", () => {
  assert.equal(f.isReadOnlyCommand("git status"), true);
  assert.equal(f.isReadOnlyCommand("Get-ChildItem src"), true);
  assert.equal(f.isReadOnlyCommand("node --version"), true);
  assert.equal(f.isReadOnlyCommand("Get-Process | Sort-Object WorkingSet64 | Select-Object -First 10"), true);
  assert.equal(f.isReadOnlyCommand("Get-CimInstance Win32_OperatingSystem | ConvertTo-Json"), true);
  assert.equal(f.isReadOnlyCommand("git status | grep x"), true);
  assert.equal(f.isReadOnlyCommand("Get-Process -ComputerName elsewhere"), false);
  assert.equal(f.isReadOnlyCommand("Get-Process | Remove-Item"), false);
  // ipconfig 只放行查看；读着不放的去请示；Select-String 作管道也是只读
  assert.equal(f.isReadOnlyCommand("ipconfig /all"), true);
  assert.equal(f.isReadOnlyCommand("ipconfig /flushdns"), false);
  assert.equal(f.isReadOnlyCommand("Get-Content app.log -Wait"), false);
  assert.equal(f.isReadOnlyCommand("tail -f app.log"), false);
  assert.equal(f.isReadOnlyCommand("Get-Content a.txt | Select-String error"), true);
  assert.equal(f.isReadOnlyCommand("rm -rf ."), false);
  assert.equal(f.isReadOnlyCommand("cat a > b"), false);
});
test("isReadOnlyCommand：回车也算断句，不拿只读名头夹带第二条指令", () => {
  // PowerShell 把单独一个 CR 当换行：`a\rb` 真跑两条。以前只挡 \n，CR 就能把删改藏在只读名下
  assert.equal(f.isReadOnlyCommand("Get-Content a.txt\rRemove-Item -Force .\\important.txt"), false);
  assert.equal(f.isReadOnlyCommand("Get-ChildItem\rRemove-Item -Recurse -Force .\\src"), false);
  assert.equal(f.isReadOnlyCommand("git status\rgit checkout -- ."), false);
  // CRLF 本来就该挡，别因为加了 CR 反而放过
  assert.equal(f.isReadOnlyCommand("Get-Content a.txt\r\nRemove-Item .\\x"), false);
  // 单行照旧是只读
  assert.equal(f.isReadOnlyCommand("Get-Content a.txt"), true);
});
test("clampLines：默认只露前 10 行，full 时全给", () => {
  const text = Array.from({ length: 14 }, (_, i) => `l${i}`).join("\n");
  const c = f.clampLines(text, false);
  assert.equal(c.clipped, true);
  assert.equal(c.total, 14);
  assert.equal(c.text.split("\n").length, 10);
  assert.equal(f.clampLines(text, true).clipped, false);
  assert.equal(f.clampLines("a\nb", false).clipped, false);
});
test("normalizeDraft：旧版字符串、残缺对象都归一成 { text, attachments, quote }", () => {
  assert.deepEqual(f.normalizeDraft("hi"), { text: "hi", attachments: [], quote: null });
  assert.deepEqual(f.normalizeDraft(null), { text: "", attachments: [], quote: null });
  assert.deepEqual(f.normalizeDraft({ text: "a", quote: { text: "q", messageId: "m" }, attachments: "x" }), {
    text: "a",
    attachments: [],
    quote: { text: "q", messageId: "m" }
  });
});
test("reasoningLive：按轮看——上次工具调用之后有新思绪、正文未起笔才算在写", () => {
  const base = { status: "streaming", reasoning: "想一想", content: "" };
  assert.equal(f.reasoningLive(base), true);
  assert.equal(f.reasoningLive({ ...base, content: "正文" }), false);
  // 第一轮已有正文、请示之后又想：steps 记着第一轮结束时的位置
  const round2 = { status: "streaming", reasoning: "想一想再想", content: "先问一下。", steps: [{ at: 5, rat: 3 }] };
  assert.equal(f.reasoningLive(round2), true);
  assert.equal(f.reasoningLive({ ...round2, content: "先问一下。答：" }), false);
  assert.equal(f.reasoningLive({ ...round2, status: "complete" }), false);
});
test("estimateText：汉字一字一 token，其余四字一 token", () => {
  assert.equal(f.estimateText("你好"), 2);
  assert.equal(f.estimateText("abcdefgh"), 2);
  assert.equal(f.estimateText("你好ab"), 3);
});
test("legacyVizHtml：旧 echarts 围栏的 option 原样当 JS 跑——注释、尾逗号、单引号、裸键名都认，</script> 不截断", () => {
  const run = text => {
    const html = f.legacyVizHtml("echarts", text),
      code = html.match(/<script>([\s\S]*)<\/script>$/)[1],
      chart = { style: {} };
    let set = null;
    new Function("document", "echarts", code)({ getElementById: () => chart }, { init: () => ({ setOption: o => (set = o) }) });
    return { html, set, height: chart.style.height };
  };
  assert.deepEqual(run('{"a":1}').set, { a: 1 });
  assert.deepEqual(run('{ /* c */ "a": 1, // x\n "b": [1,2,], }').set, { a: 1, b: [1, 2] });
  const titled = run("{ title: { text: 'T' }, height: 400 }");
  assert.deepEqual(titled.set, { title: { text: "T" } });
  assert.equal(titled.height, "400px");
  assert.ok(!run('{ "t": "</script><b>" }').html.slice(0, -"</script>".length).includes("</script><b>"));
  assert.equal(f.legacyVizHtml("mermaid", "graph LR\nA-->B"), '<pre class="mermaid">graph LR\nA--&gt;B</pre>');
});
test("titleFrom / quotedText：标题截 28 字，引文按 > 逐行前缀", () => {
  assert.equal(f.titleFrom("  a   b  ", []), "a b");
  assert.equal(f.titleFrom("", [{ name: "x.pdf" }]), "关于 x.pdf");
  assert.equal(f.titleFrom("一".repeat(40), []).length, 29);
  assert.equal(f.quotedText({ content: "为何", quote: { text: "甲\n乙" } }), "> 甲\n> 乙\n\n为何");
  assert.equal(f.quotedText({ content: "x" }), "x");
});
test("limitLabel：上限的标签", () => {
  assert.equal(f.limitLabel(32 * 1048576), "32 MB");
  assert.equal(f.limitLabel(2048 * 1048576), "2 GB");
});
test("trailGroups：同一轮的步骤归一组，记下这轮的话与思绪的起止", () => {
  const groups = f.trailGroups({
    steps: [
      { at: 3, rat: 2 },
      { at: 3, rat: 2 },
      { at: 9, rat: 5 }
    ]
  });
  assert.equal(groups.length, 2);
  assert.deepEqual([groups[0].from, groups[0].at, groups[0].steps.length], [0, 3, 2]);
  assert.deepEqual([groups[1].from, groups[1].at, groups[1].rfrom, groups[1].rat], [3, 9, 2, 5]);
  // 同一轮里后来的步骤把思绪边界推到 8：下一组从 8 起，不从 2 起（否则 2..8 那段会显示两次）
  const pushed = f.trailGroups({
    steps: [
      { at: 3, rat: 2 },
      { at: 3, rat: 8 },
      { at: 9, rat: 12 }
    ]
  });
  assert.deepEqual([pushed[0].rfrom, pushed[0].rat], [0, 8]);
  assert.deepEqual([pushed[1].rfrom, pushed[1].rat], [8, 12]);
});
test("repairEchartsOption：系列指到不存在的轴、轴指到不存在的格子都收回来，漏了 type 按数据补", () => {
  const fixed = repairEchartsOption({
    grid: [{}, {}],
    xAxis: [{ gridIndex: 0 }, { gridIndex: 3 }],
    yAxis: [{ gridIndex: 0 }, { gridIndex: 1 }],
    series: [
      { data: [1, 2], xAxisIndex: 5, yAxisIndex: 1 },
      { data: [{ name: "a", value: 1 }], xAxisIndex: 0, yAxisIndex: 0 }
    ]
  });
  assert.equal(fixed.xAxis[1].gridIndex, 1);
  assert.equal(fixed.series[0].xAxisIndex, 1);
  assert.equal(fixed.series[0].type, "bar");
  const pie = repairEchartsOption({ series: { data: [{ name: "a", value: 1 }] } });
  assert.equal(pie.series[0].type, "pie");
  assert.equal(pie.series[0].xAxisIndex, undefined);
  assert.equal(pie.grid, undefined);
});
test("repairEchartsOption：直角坐标的标签算进格子，没写格子的头一回收紧四边，增量更新不动边距", () => {
  const bare = repairEchartsOption({ xAxis: { data: ["a"] }, yAxis: {}, series: [{ type: "line", data: [1] }] });
  assert.deepEqual(bare.grid, { containLabel: true, top: 16, bottom: 12, left: 12, right: 16 });
  const dressed = repairEchartsOption({
    title: { text: "t" },
    legend: { bottom: 0 },
    xAxis: { name: "n" },
    yAxis: { name: "次数" },
    series: [{ type: "line", data: [1] }]
  });
  assert.deepEqual(dressed.grid, { containLabel: true, top: 60, bottom: 40, left: 12, right: 48 });
  const own = repairEchartsOption({ grid: [{ left: 80 }, { containLabel: false }], xAxis: {}, yAxis: {}, series: [] });
  assert.deepEqual(own.grid, [{ left: 80, containLabel: true }, { containLabel: false }]);
  const busy = repairEchartsOption({ dataZoom: [{ type: "slider" }], xAxis: {}, yAxis: {}, series: [] });
  assert.deepEqual(busy.grid, { containLabel: true });
  assert.equal(repairEchartsOption({ xAxis: { data: ["b"] } }, false).grid, undefined);
});
test("anthropicRequest：system 单列、工具结果并进 user、思考块回传、工具定义与思考预算换算", () => {
  const body = f.anthropicRequest({
    model: "claude-sonnet-4-5",
    max_tokens: 4096,
    temperature: 0.7,
    reasoning_effort: "medium",
    tools: [
      {
        type: "function",
        function: { name: "read_file", description: "读", parameters: { type: "object", properties: { path: { type: "string" } } } }
      }
    ],
    messages: [
      { role: "system", content: "你是言" },
      {
        role: "user",
        content: [
          { type: "text", text: "看看", cache_control: { type: "ephemeral" } },
          { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }
        ]
      },
      {
        role: "assistant",
        content: "我读一下",
        tool_calls: [{ id: "t1", type: "function", function: { name: "read_file", arguments: '{"path":"a.js"}' } }],
        thinking_blocks: [
          { thinking: "想", signature: "sig" },
          { thinking: "", signature: "sig2" }
        ]
      },
      { role: "tool", tool_call_id: "t1", content: "const a = 1" },
      { role: "user", content: "补一句" }
    ]
  });
  // 提示缓存：系统提示末尾一处、页面标的这一问首段一处、上一次请求的末尾一处、整段对话最后一块一处，共四处
  assert.deepEqual(body.system, [{ type: "text", text: "你是言", cache_control: { type: "ephemeral" } }]);
  assert.deepEqual(body.messages[0].content[0], { type: "text", text: "看看", cache_control: { type: "ephemeral" } });
  assert.deepEqual(body.messages[0].content[1].cache_control, { type: "ephemeral" });
  assert.equal(
    body.messages[1].content.some(b => b.cache_control),
    false
  );
  assert.equal(JSON.stringify(body).split('"cache_control"').length - 1, 4);
  assert.deepEqual(body.messages.at(-1).content.at(-1), { type: "text", text: "补一句", cache_control: { type: "ephemeral" } });
  assert.equal(body.thinking.budget_tokens, 8192);
  assert.equal(body.max_tokens, 8192 + 4096);
  assert.equal(body.temperature, undefined);
  assert.deepEqual(body.tools[0], {
    name: "read_file",
    description: "读",
    input_schema: { type: "object", properties: { path: { type: "string" } } }
  });
  assert.equal(body.messages.length, 3);
  assert.deepEqual(body.messages[0].content[1].source, { type: "base64", media_type: "image/png", data: "AAAA" });
  assert.deepEqual(
    body.messages[1].content.map(b => b.type),
    ["thinking", "thinking", "text", "tool_use"]
  );
  // 字是空的思考块（思绪不回、进度块）只剩签名，照样回传
  assert.deepEqual(body.messages[1].content[1], { type: "thinking", thinking: "", signature: "sig2" });
  assert.deepEqual(body.messages[1].content[3].input, { path: "a.js" });
  assert.deepEqual(
    body.messages[2].content.map(b => b.type),
    ["tool_result", "text"]
  );
  assert.equal(
    f.anthropicRequest({ model: "m", messages: [{ role: "assistant", content: "先" }], temperature: 1.7 }).messages[0].role,
    "user"
  );
  assert.equal(f.anthropicRequest({ model: "m", messages: [{ role: "user", content: "x" }], temperature: 1.7 }).temperature, 1);
  // 新模型：思考是 adaptive、深浅走 effort；4.7 起不带 temperature、要回思考摘要；5 起不选档位也在想
  const opus5 = f.anthropicRequest({
    model: "claude-opus-5",
    messages: [{ role: "user", content: "x" }],
    temperature: 0.7,
    reasoning_effort: "high"
  });
  assert.deepEqual(opus5.thinking, { type: "adaptive", display: "summarized" });
  assert.deepEqual(opus5.output_config, { effort: "high" });
  assert.equal(opus5.temperature, undefined);
  assert.equal(opus5.max_tokens, 32000);
  const opus5Default = f.anthropicRequest({ model: "claude-opus-5", messages: [{ role: "user", content: "x" }], temperature: 0.7 });
  assert.deepEqual(opus5Default.thinking, { type: "adaptive", display: "summarized" });
  assert.equal(opus5Default.output_config, undefined);
  const opus48 = f.anthropicRequest({ model: "claude-opus-4-8", messages: [{ role: "user", content: "x" }], temperature: 0.7 });
  assert.equal(opus48.thinking, undefined);
  assert.equal(opus48.temperature, undefined);
  const sonnet46 = f.anthropicRequest({
    model: "claude-sonnet-4-6",
    messages: [{ role: "user", content: "x" }],
    reasoning_effort: "xhigh"
  });
  assert.deepEqual(sonnet46.thinking, { type: "adaptive" });
  assert.deepEqual(sonnet46.output_config, { effort: "high" });
  const sonnet46Plain = f.anthropicRequest({ model: "claude-sonnet-4-6", messages: [{ role: "user", content: "x" }], temperature: 0.4 });
  assert.equal(sonnet46Plain.temperature, 0.4);
  const haiku = f.anthropicRequest({ model: "claude-haiku-4-5", messages: [{ role: "user", content: "x" }], reasoning_effort: "low" });
  assert.equal(haiku.thinking.budget_tokens, 2048);
  // Haiku 5.5 与大的一样走 adaptive、不带 temperature；走预算的老模型「最高」档不越过它的输出上限
  const haiku55 = f.anthropicRequest({
    model: "claude-haiku-5-5",
    messages: [{ role: "user", content: "x" }],
    temperature: 0.3,
    reasoning_effort: "max"
  });
  assert.deepEqual(haiku55.thinking, { type: "adaptive", display: "summarized" });
  assert.deepEqual(haiku55.output_config, { effort: "max" });
  assert.equal(haiku55.temperature, undefined);
  const sonnet45 = f.anthropicRequest({ model: "claude-sonnet-4-5", messages: [{ role: "user", content: "x" }], reasoning_effort: "max" });
  assert.ok(sonnet45.max_tokens <= 64000 && sonnet45.thinking.budget_tokens < sonnet45.max_tokens);
  const opus41 = f.anthropicRequest({ model: "claude-opus-4-1", messages: [{ role: "user", content: "x" }], reasoning_effort: "xhigh" });
  assert.ok(opus41.max_tokens <= 32000 && opus41.thinking.budget_tokens < opus41.max_tokens);
  // 3.x 把代际放在中间（claude-3-7-sonnet-…）：也要认出——不认就按 0 算，最高档的 65536 原样发出去，3.7 / 3.5 都回 400
  const sonnet37 = f.anthropicRequest({
    model: "claude-3-7-sonnet-20250219",
    messages: [{ role: "user", content: "x" }],
    reasoning_effort: "max"
  });
  assert.ok(sonnet37.max_tokens <= 64000 && sonnet37.thinking.budget_tokens < sonnet37.max_tokens);
  const sonnet35 = f.anthropicRequest({
    model: "claude-3-5-sonnet-20241022",
    messages: [{ role: "user", content: "x" }],
    reasoning_effort: "max"
  });
  assert.ok(sonnet35.max_tokens <= 8192 && !sonnet35.thinking, "3.5 没有思考，也不超 8192");
  const opus3 = f.anthropicRequest({
    model: "claude-3-opus-20240229",
    messages: [{ role: "user", content: "x" }],
    reasoning_effort: "max"
  });
  assert.ok(opus3.max_tokens <= 4096 && !opus3.thinking, "Opus 3 是 4096，不按 Opus 4 的 32k 算");
  assert.equal(f.anthropicEndpoint("https://api.anthropic.com/v1/"), "https://api.anthropic.com/v1/messages");
  assert.equal(f.anthropicLike({ baseUrl: "https://api.anthropic.com" }), true);
  assert.equal(f.anthropicLike({ baseUrl: "https://api.anthropic.com", api: "openai" }), false);
});
test("anthropicToOpenAiStream：事件流换成 OpenAI 风格分块——文字、思考、工具调用、签名、用量、[DONE]", async () => {
  const events = [
    ["message_start", { type: "message_start", message: { model: "claude-x", usage: { input_tokens: 4, cache_read_input_tokens: 6 } } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "想一想" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig1" } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["content_block_start", { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "先读" } }],
    ["content_block_stop", { type: "content_block_stop", index: 1 }],
    [
      "content_block_start",
      { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_1", name: "read_file", input: {} } }
    ],
    ["content_block_delta", { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"path":' } }],
    ["content_block_delta", { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '"a.js"}' } }],
    ["content_block_stop", { type: "content_block_stop", index: 2 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 7 } }],
    ["message_stop", { type: "message_stop" }]
  ];
  const raw = events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join("");
  const stream = new Blob([raw]).stream().pipeThrough(f.anthropicToOpenAiStream("claude"));
  const text = await new Response(stream).text();
  const chunks = text
    .split("\n\n")
    .filter(Boolean)
    .map(line => line.replace(/^data: /, ""));
  assert.equal(chunks.at(-1), "[DONE]");
  const deltas = chunks.slice(0, -1).map(c => JSON.parse(c));
  assert.equal(deltas[0].choices[0].delta.reasoning_content, "想一想");
  assert.deepEqual(deltas[1].choices[0].delta.thinking_block, { thinking: "想一想", signature: "sig1" });
  assert.equal(deltas[2].choices[0].delta.content, "先读");
  const calls = deltas.flatMap(d => d.choices[0].delta.tool_calls || []);
  assert.equal(calls[0].id, "toolu_1");
  assert.equal(calls[0].function.name, "read_file");
  assert.equal(calls.map(c => c.function.arguments).join(""), '{"path":"a.js"}');
  const last = deltas.at(-1);
  assert.equal(last.choices[0].finish_reason, "tool_calls");
  assert.deepEqual(last.usage, { prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 6 }, completion_tokens: 7, total_tokens: 17 });
  assert.equal(last.model, "claude-x");
});
test("anthropicToOpenAiStream：流到半途的 error 事件按流里的报错交出，不写进正文", async () => {
  const raw = [
    ["message_start", { type: "message_start", message: { model: "claude-x", usage: { input_tokens: 3 } } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "写到一半" } }],
    ["error", { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }]
  ]
    .map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
    .join("");
  const text = await new Response(new Blob([raw]).stream().pipeThrough(f.anthropicToOpenAiStream("claude"))).text();
  const chunks = text
    .split("\n\n")
    .filter(Boolean)
    .map(line => line.replace(/^data: /, ""));
  const last = JSON.parse(chunks.at(-1));
  assert.match(last.error.message, /overloaded_error/);
  assert.equal(last.choices, undefined);
  assert.ok(!chunks.some(c => c.includes("接口错误")));
});
test("anthropicToOpenAiStream：没等到 message_stop 就断流，不补 [DONE]、不冒充写完", async () => {
  const raw = [
    ["message_start", { type: "message_start", message: { model: "claude-x", usage: { input_tokens: 3 } } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "写到一半" } }]
  ]
    .map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
    .join("");
  const text = await new Response(new Blob([raw]).stream().pipeThrough(f.anthropicToOpenAiStream("claude"))).text();
  assert.ok(!text.includes("[DONE]"));
  assert.ok(!text.includes('"finish_reason":"'));
});
test("isReadOnlyCommand：git 带 --output / --ext-diff 不算只读", () => {
  assert.equal(f.isReadOnlyCommand("git log --oneline"), true);
  assert.equal(f.isReadOnlyCommand("git log --output=out.txt"), false);
  assert.equal(f.isReadOnlyCommand("git diff --ext-diff"), false);
  assert.equal(f.isReadOnlyCommand("git diff"), false);
  assert.equal(f.isReadOnlyCommand("git diff --no-textconv"), false);
  assert.equal(f.isReadOnlyCommand("git diff -- --no-textconv --no-ext-diff"), false);
  assert.equal(f.isReadOnlyCommand("git diff --no-textconv --no-ext-diff"), true);
  assert.equal(f.isReadOnlyCommand("git show --textconv HEAD"), false);
  assert.equal(f.isReadOnlyCommand("git log -p"), false);
  assert.equal(f.isReadOnlyCommand("git log -p --no-textconv --no-ext-diff"), true);
  assert.equal(f.isReadOnlyCommand("mount"), true);
  assert.equal(f.isReadOnlyCommand("mount /dev/example /mnt/example"), false);
});
test("isReadOnlyCommand：带圆括号子表达式的指令不算只读", () => {
  assert.equal(f.isReadOnlyCommand("Get-ChildItem (New-Item pwn.txt -Value 1)"), false);
  assert.equal(f.isReadOnlyCommand('cat (node -e "console.log(1)")'), false);
});
test("mergeConfig3：自己改过的取自己的，没改的取对方的；按 id 并增删，用量相加", () => {
  const base = {
    version: 5,
    settings: { name: "甲", theme: "light", width: 760 },
    profiles: [
      { id: "a", name: "A", quota: "", usedTokens: 100 },
      { id: "b", name: "B", quota: "", usedTokens: 0 },
      { id: "c", name: "C", quota: "", usedTokens: 0 }
    ],
    memory: { enabled: true, items: [{ id: "m1", category: "一", text: "旧" }] },
    drafts: { x: { text: "草" } }
  };
  const mine = {
    ...base,
    settings: { name: "乙", theme: "light", width: 760 },
    profiles: [
      { id: "a", name: "A", quota: "", usedTokens: 130 },
      { id: "c", name: "C", quota: "", usedTokens: 0 },
      { id: "d", name: "D" }
    ],
    memory: {
      enabled: true,
      items: [
        { id: "m1", category: "一", text: "旧" },
        { id: "m2", category: "二", text: "我记的" }
      ]
    },
    drafts: {}
  };
  const theirs = {
    ...base,
    settings: { name: "甲", theme: "dark", width: 760 },
    profiles: [
      { id: "a", name: "A 改名", quota: "", usedTokens: 150 },
      { id: "b", name: "B", quota: "", usedTokens: 0 },
      { id: "c", name: "C", quota: "", usedTokens: 0 },
      { id: "e", name: "E" }
    ],
    memory: {
      enabled: true,
      items: [
        { id: "m1", category: "一", text: "旧" },
        { id: "m3", category: "三", text: "它记的" }
      ]
    },
    drafts: { x: { text: "草" }, y: { text: "它的草稿" } }
  };
  const merged = f.mergeConfig3(base, mine, theirs);
  assert.deepEqual(merged.settings, { name: "乙", theme: "dark", width: 760 });
  // b 我删了、它没动：删；d 我新加、e 它新加：都留；a 两边都改：名字取它的，用量两边相加
  assert.deepEqual(
    merged.profiles.map(p => p.id),
    ["a", "c", "e", "d"]
  );
  assert.equal(merged.profiles[0].name, "A 改名");
  assert.equal(merged.profiles[0].usedTokens, 180);
  assert.deepEqual(
    merged.memory.items.map(item => item.id),
    ["m1", "m3", "m2"]
  );
  // 草稿 x 我发出去了（删了）、它没动：删；y 它新写的：留
  assert.deepEqual(Object.keys(merged.drafts), ["y"]);
});
test("mergeConfig3：用量取对方的加上这边未确认的，基准旧了也不翻倍", () => {
  const profile = (usedTokens, name = "A") => ({ id: "a", name, quota: "", usedTokens });
  const meta = (p, theme = "light") => ({
    version: 6,
    settings: { theme },
    profiles: [p],
    memory: { enabled: true, items: [] },
    drafts: {}
  });
  // 自己写下的那份没听到回音：磁盘上就是自己这份，基准还停在早先
  const base = meta(profile(1000)),
    mine = meta(profile(5000), "dark"),
    theirs = meta(profile(5000), "dark");
  assert.equal(f.mergeConfig3(base, mine, theirs).profiles[0].usedTokens, 9000);
  assert.equal(f.mergeConfig3(base, mine, theirs, () => 0).profiles[0].usedTokens, 5000);
  // 对方也花了：取它的，加上这边还没写下的
  assert.equal(f.mergeConfig3(base, meta(profile(5030), "dark"), meta(profile(5200)), () => 30).profiles[0].usedTokens, 5230);
});
test("mergeConfig3：两处各添预设、分组、MCP 与环境工具时都留下", () => {
  const base = {
    version: 5,
    settings: {
      presets: [{ id: "p0", name: "原有" }],
      groups: [{ id: "g0", name: "原有" }],
      mcpServers: { original: { command: "old" } },
      env: { packs: ["data", "office", "web"], pip: "", npm: "", mirror: "china" }
    },
    profiles: [],
    memory: { enabled: true, items: [] },
    drafts: {}
  };
  const mine = structuredClone(base),
    theirs = structuredClone(base);
  mine.settings.presets.push({ id: "p1", name: "这边" });
  mine.settings.groups.push({ id: "g1", name: "这边" });
  mine.settings.mcpServers.alpha = { command: "a" };
  mine.settings.env.packs.push("image");
  mine.settings.env.pip = "sympy";
  theirs.settings.presets.push({ id: "p2", name: "那边" });
  theirs.settings.groups.push({ id: "g2", name: "那边" });
  theirs.settings.mcpServers.beta = { command: "b" };
  theirs.settings.env.packs.push("media");
  theirs.settings.env.mirror = "official";
  const merged = f.mergeConfig3(base, mine, theirs).settings;
  assert.deepEqual(
    merged.presets.map(p => p.id),
    ["p0", "p2", "p1"]
  );
  assert.deepEqual(
    merged.groups.map(g => g.id),
    ["g0", "g2", "g1"]
  );
  assert.deepEqual(Object.keys(merged.mcpServers), ["original", "beta", "alpha"]);
  assert.deepEqual(merged.env.packs, ["data", "office", "web", "media", "image"]);
  assert.equal(merged.env.pip, "sympy");
  assert.equal(merged.env.mirror, "official");
});
test("mergeConfig3：目录组的名字按目录合并，两页各改一个不互相盖掉", () => {
  const meta = names => ({
    version: 6,
    settings: { theme: "light", workdirNames: names },
    profiles: [],
    memory: { enabled: true, items: [] },
    drafts: {}
  });
  // 同一份底子，这边给 b 起名、那边给 a 起名：两个名字都该留下（整份换掉会只剩后写的那个）
  const merged = f.mergeConfig3(meta({}), meta({ "E:/b": "乙" }), meta({ "E:/a": "甲" })).settings;
  assert.deepEqual(merged.workdirNames, { "E:/a": "甲", "E:/b": "乙" });
  // 一边改回目录名（删掉那个键）、另一边没动它：删照键传播，另一边新起的名字留着
  const removed = f.mergeConfig3(
    meta({ "E:/a": "甲", "E:/b": "乙" }),
    meta({ "E:/b": "乙" }),
    meta({ "E:/a": "甲", "E:/b": "乙", "E:/c": "丙" })
  ).settings;
  assert.deepEqual(removed.workdirNames, { "E:/b": "乙", "E:/c": "丙" });
});
test("mergeConfig3：「哪一组停在原处」的时刻也按键合并，两页各删不同组不互相盖掉", () => {
  const meta = groupAt => ({
    version: 6,
    settings: { theme: "light", groupAt },
    profiles: [],
    memory: { enabled: true, items: [] },
    drafts: {}
  });
  const merged = f.mergeConfig3(
    meta({}),
    meta({ "group:g1": "2026-11-14T10:00:00Z" }),
    meta({ "group:g2": "2026-11-14T11:00:00Z" })
  ).settings;
  assert.deepEqual(merged.groupAt, { "group:g2": "2026-11-14T11:00:00Z", "group:g1": "2026-11-14T10:00:00Z" });
  // 同一组两边都往后挪过时刻（各删了一段）：取较晚的那个——先写盘的那页再存一次，不会把晚的盖回早的
  const same = key =>
    f.mergeConfig3(
      meta({ [key]: "2026-11-14T09:00:00Z" }),
      meta({ [key]: "2026-11-14T10:00:00Z" }),
      meta({ [key]: "2026-11-14T11:00:00Z" })
    ).settings.groupAt[key];
  assert.equal(same("group:g1"), "2026-11-14T11:00:00Z");
  assert.equal(same("E:/proj"), "2026-11-14T11:00:00Z");
  // 组删空（这一页把键清了）、另一边没动：键跟着删，组不再留着旧时刻
  const cleared = f.mergeConfig3(
    meta({ "group:g1": "2026-11-14T09:00:00Z" }),
    meta({}),
    meta({ "group:g1": "2026-11-14T09:00:00Z" })
  ).settings;
  assert.equal("group:g1" in (cleared.groupAt || {}), false);
});
test("looksLikeMermaid / liftBareHtml：写岔了的流程图、没包围栏的交互内容照样认得，普通代码与别的 HTML 不误伤", () => {
  assert.equal(f.looksLikeMermaid("flowchart TD\n  A --> B"), true);
  assert.equal(f.looksLikeMermaid("%% 注\ngraph LR;\n  A --> B"), true);
  assert.equal(f.looksLikeMermaid("sequenceDiagram\n  A->>B: hi"), true);
  assert.equal(f.looksLikeMermaid("graph = build()\nprint(graph)"), false);
  assert.equal(f.looksLikeMermaid("pie = 3.14"), false);
  assert.equal(
    f.liftBareHtml('前文\n<pre class="mermaid">\nflowchart TD\n  A --> B\n</pre>\n后文 <pre>别的</pre>'),
    '前文\n```html\n<pre class="mermaid">\nflowchart TD\n  A --> B\n</pre>\n```\n后文 <pre>别的</pre>'
  );
  const fenced = '```html\n<pre class="mermaid">graph TD\nA-->B</pre>\n```';
  assert.equal(f.liftBareHtml(fenced), fenced);
  // 卡片与脚本连成一段（中间空一行也算），脚本里的空行不断段；之后的正文留在外头
  const card = '<div class="card">\n<div id="c"></div>\n</div>',
    script = '<script src="yan:echarts"></script>\n<script>\nconst a = 1;\n\necharts.init(c);\n</script>';
  assert.equal(
    f.liftBareHtml(`看了。\n\n${card}\n\n${script}\n\n**1.** 正文`),
    `看了。\n\n\`\`\`html\n${card}\n\n${script}\n\`\`\`\n\n**1.** 正文`
  );
  // 没有脚本的 HTML 照常交给 Markdown；脚本里出现 ``` 时围栏加长
  assert.equal(f.liftBareHtml("<details>\n<summary>x</summary>\n</details>"), "<details>\n<summary>x</summary>\n</details>");
  assert.equal(f.liftBareHtml("<script>\n```\n</script>"), "````html\n<script>\n```\n</script>\n````");
  // 流式中脚本还没合上：围栏也开着，尾段画成占位框
  assert.equal(f.liftBareHtml("<script>\nlet x"), "```html\n<script>\nlet x");
});
test("contextOverflow / learnContextWindow：vLLM 连带列出 0 个输出 token 的也算放不下，max_tokens 给大了不算", () => {
  const vllm =
    "This model's maximum context length is 32768 tokens. However, you requested 0 output tokens and your prompt contains at least 32769 input tokens, for a total of at least 32769 tokens.";
  assert.equal(f.contextOverflow(vllm), true);
  assert.equal(
    f.contextOverflow("This model's maximum context length is 16000 tokens. However, your messages resulted in 20000 tokens."),
    true
  );
  assert.equal(f.contextOverflow("prompt is too long: 210000 tokens > 200000 maximum"), true);
  assert.equal(
    f.contextOverflow(
      "This model's maximum context length is 32768 tokens. However, you requested 500000 output tokens and your prompt contains at least 20 input tokens."
    ),
    false
  );
  assert.equal(f.contextOverflow("max_tokens is too large: this model supports at most 8192 output tokens"), false);
  assert.equal(f.contextOverflow("context deadline exceeded"), false);
  const p = { contextWindow: "" };
  f.learnContextWindow(p, vllm);
  assert.equal(p.contextWindow, 32768);
  const claude = { contextWindow: "" };
  f.learnContextWindow(claude, "prompt is too long: 210000 tokens > 200000 maximum");
  assert.equal(claude.contextWindow, 200000);
  const set = { contextWindow: 20000 };
  f.learnContextWindow(set, vllm);
  assert.equal(set.contextWindow, 20000);
  // 自建服务前头网关的写法：输入超了算放不下、窗口记得下；要的输出一项就超窗口仍不算
  const gateway = "Input 86713 tokens + requested output 16384 + safety margin 256 exceeds context 98304. Available output budget: 11335.";
  assert.equal(f.contextOverflow(gateway), true);
  assert.equal(f.contextOverflow("Input 20 tokens + requested output 500000 + safety margin 256 exceeds context 98304."), false);
  const q = { contextWindow: "" };
  f.learnContextWindow(q, gateway);
  assert.equal(q.contextWindow, 98304);
});
test("upstreamError：各家报错的样子都取得出那句话，不是 JSON 的取原文", async () => {
  const says = (body, status = 400) => upstreamError(new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));
  assert.equal(await says({ error: { message: "bad key" } }), "bad key");
  assert.equal(await says({ error: "桥接的话" }), "桥接的话");
  assert.equal(await says({ object: "error", message: "old vllm" }), "old vllm");
  assert.equal(await says({ detail: "Not Found" }, 404), "Not Found");
  assert.match(
    await says({ detail: [{ loc: ["body", "reasoning_effort"], msg: "Input should be 'low', 'medium' or 'high'" }] }),
    /reasoning_effort.*'low'/
  );
  assert.equal(await says("modal-http: app stopped", 502), "modal-http: app stopped");
  assert.equal(await says("", 500), "上游接口返回 500");
});
test("describeResponseError：页面只读桥接回的 { error }，不是 JSON 的取原文", async () => {
  const says = (body, status = 400) =>
    f.describeResponseError(new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));
  assert.equal(await says({ error: "桥接的话" }), "桥接的话");
  assert.equal(await says("modal-http: app stopped", 502), "modal-http: app stopped");
  assert.equal(await says("", 500), "请求失败（500）");
});
test("OpenAI 兼容：DashScope 的档位换成预算，别家原样；思考块去掉", () => {
  const payload = { model: "qwen", messages: [{ role: "assistant", content: "x", thinking_blocks: [{}] }], reasoning_effort: "high" };
  const dash = openaiProvider.request(payload, { baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen" });
  assert.equal(dash.reasoning_effort, undefined);
  assert.equal(dash.enable_thinking, true);
  assert.equal(dash.thinking_budget, 32768);
  assert.equal(dash.messages[0].thinking_blocks, undefined);
  const plain = openaiProvider.request(payload, { baseUrl: "https://example.com/v1", model: "gpt" });
  assert.equal(plain.reasoning_effort, "high");
  assert.equal(plain.enable_thinking, undefined);
  assert.deepEqual(openaiProvider.levels({ baseUrl: "https://dashscope.aliyuncs.com/v1" }), ["low", "medium", "high", "max"]);
  assert.equal(openaiProvider.levels({ baseUrl: "https://example.com/v1" }), null);
});
test("硅基流动：Qwen 之类换成预算，DeepSeek-V4 与 GLM-5.2 照送 reasoning_effort；模型列表只要对话的", () => {
  const sf = model => ({ api: "siliconflow", baseUrl: "https://api.siliconflow.cn/v1", model });
  const payload = { model: "Qwen/Qwen3-32B", messages: [{ role: "user", content: "x" }], reasoning_effort: "max" };
  const qwen = openaiProvider.request(payload, sf("Qwen/Qwen3-32B"));
  assert.equal(qwen.reasoning_effort, undefined);
  assert.equal(qwen.enable_thinking, true);
  assert.equal(qwen.thinking_budget, 32768);
  const deepseek = openaiProvider.request(payload, sf("Pro/deepseek-ai/DeepSeek-V4"));
  assert.equal(deepseek.reasoning_effort, "max");
  assert.equal(deepseek.enable_thinking, undefined);
  assert.deepEqual(openaiProvider.levels(sf("zai-org/GLM-5.2")), ["high", "max"]);
  assert.deepEqual(openaiProvider.levels(sf("Qwen/Qwen3-32B")), ["low", "medium", "high", "max"]);
  // 旧配置选的 OpenAI 兼容、地址是硅基流动的，一样认得
  assert.equal(
    openaiProvider.request(payload, { baseUrl: "https://api.siliconflow.com/v1", model: "Qwen/Qwen3-32B" }).thinking_budget,
    32768
  );
  assert.equal(String(openaiProvider.modelsUrl(sf(""))), "https://api.siliconflow.cn/v1/models?sub_type=chat");
  assert.equal(String(openaiProvider.modelsUrl({ baseUrl: "https://example.com/v1" })), "https://example.com/v1/models");
});
test("结束原因：认不出的原样交出，由页面的白名单判半途被掐；被遮蔽的思考块照原样回传", async () => {
  const stopWith = async reason => {
    const raw = [
      ["message_start", { type: "message_start", message: { model: "claude-x", usage: { input_tokens: 3 } } }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: reason }, usage: { output_tokens: 1 } }],
      ["message_stop", { type: "message_stop" }]
    ]
      .map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
      .join("");
    const text = await new Response(new Blob([raw]).stream().pipeThrough(f.anthropicToOpenAiStream("claude"))).text();
    return JSON.parse(
      text
        .split("\n\n")
        .filter(Boolean)
        .at(-2)
        .replace(/^data: /, "")
    ).choices[0].finish_reason;
  };
  assert.equal(await stopWith("end_turn"), "stop");
  assert.equal(await stopWith("max_tokens"), "length");
  assert.equal(await stopWith("model_context_window_exceeded"), "context_length");
  assert.equal(await stopWith("refusal"), "refusal");
  const redacted = [
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "redacted_thinking", data: "密文" } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }]
  ]
    .map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
    .join("");
  const out = await new Response(new Blob([redacted]).stream().pipeThrough(f.anthropicToOpenAiStream("claude"))).text();
  assert.deepEqual(JSON.parse(out.replace(/^data: /, "")).choices[0].delta.thinking_block, { redacted: "密文" });
  const body = f.anthropicRequest({
    model: "claude-opus-5",
    messages: [
      { role: "user", content: "x" },
      {
        role: "assistant",
        content: "",
        thinking_blocks: [{ redacted: "密文" }, { thinking: "想", signature: "s" }],
        tool_calls: [{ id: "t", function: { name: "f", arguments: "{}" } }]
      },
      { role: "tool", tool_call_id: "t", content: "好" }
    ]
  });
  assert.deepEqual(
    body.messages[1].content.map(block => block.type),
    ["redacted_thinking", "thinking", "tool_use"]
  );
  const { responsesToOpenAiStream } = requireFrom(import.meta.url)("../../server/model/chatgpt.js");
  const incomplete = `data: ${JSON.stringify({ type: "response.incomplete", response: { usage: {}, incomplete_details: { reason: "content_filter" } } })}\n\n`;
  const cut = await new Response(new Blob([incomplete]).stream().pipeThrough(responsesToOpenAiStream("gpt"))).text();
  assert.equal(JSON.parse(cut.split("\n\n")[0].replace(/^data: /, "")).choices[0].finish_reason, "content_filter");
});
test("dropStaleThoughts：一答之内改过较早的往来，改处之后的思考块不再送回（Anthropic 的签名记着前文）", () => {
  const send = (history, profile) => {
    f.dropStaleThoughts(history, profile);
    f.rememberSentHistory(history, profile);
  };
  const claude = { api: "anthropic" };
  const think = n => [{ thinking: `想${n}`, signature: `s${n}` }];
  const round = n => [
    { role: "assistant", content: "", thinking_blocks: think(n), tool_calls: [{ id: `t${n}`, function: { name: "f", arguments: "{}" } }] },
    { role: "tool", tool_call_id: `t${n}`, content: `结果${n}` }
  ];
  const history = [{ role: "user", content: "问" }, ...round(1)];
  send(history, claude);
  history.push(...round(2));
  // 只往后接：都留着
  send(history, claude);
  assert.ok(history[1].thinking_blocks && history[3].thinking_blocks);
  // 第 1 轮的结果换了字（旧截图过期）：它之前的第 1 轮思考还算数，之后的第 2 轮作废
  history[2].content = "结果1（画面已过期）";
  history.push(...round(3));
  send(history, claude);
  assert.ok(history[1].thinking_blocks);
  assert.equal(history[3].thinking_blocks, undefined);
  assert.equal(history[5].thinking_blocks, undefined);
  // 前几轮压成笔记（splice）：笔记之后的一概不带
  history.push(...round(4));
  history.splice(1, 4, { role: "assistant", content: "笔记" }, { role: "user", content: "接着做" });
  send(history, claude);
  assert.ok(history.every(item => !item.thinking_blocks));
  // 别家（ChatGPT 的加密推理不绑前文）不动
  const other = [{ role: "user", content: "问" }, ...round(1)];
  send(other, { api: "chatgpt" });
  other[0].content = "改过的问";
  send(other, { api: "chatgpt" });
  assert.ok(other[1].thinking_blocks);
});
