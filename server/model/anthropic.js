// 言 · Anthropic 适配：页面与桥接内部一律用 OpenAI 的格式（消息、工具、流式分块）；接 Anthropic 时在这里换一层——
// 把 OpenAI 格式的请求换成 Messages API 的，再把它的事件流换回 OpenAI 风格的 SSE 分块，其余代码一字不动。
// 登记的样子见 index.js 开头
"use strict";
const { translateSse } = require("./sse.js");
const ANTHROPIC_VERSION = "2023-06-01";
// 老模型（4.5 及以前、Haiku、认不出型号的）：思考档位换成思考预算（token）；预算得小于 max_tokens，不够就把 max_tokens 抬上去
const ANTHROPIC_BUDGETS = { minimal: 1024, low: 2048, medium: 8192, high: 16384, xhigh: 32768, max: 65536 };
// 模型代际：4.6 起思考改为 adaptive、深浅由 effort 定（预算在 4.7 起一律 400）；4.7 起不收 temperature（也是 400），
// 思绪默认不回、要明说 summarized；5 起不带 thinking 也照样在想；xhigh 一档 4.7 起才有。Haiku 也一样（4.5 还是预算，5.5 只收 adaptive）。
// 认不出型号的按最老的处理：带 thinking 是 400（3.7 才有），输出上限按 3.5 的 8192——认成「无上限」会把默认的 32000 原样发出去，3.5 上是 400。
// output：走预算的老模型输出上限（Opus 4 / 4.1 是 32k，其余 4.x、3.7 是 64k），预算连同输出不能越过它
function anthropicGeneration(model) {
  // 点号写法（claude-3.5-sonnet、claude-opus-4.5）也照它真实那一代认：只把「数字.数字」那一段里的点换成连字符，
  // 别处的点、别的别名一概不动（`anthropic/claude-model-4.5` 这类照旧认不出，走下面的兜底）
  const text = String(model || "")
      .toLowerCase()
      .replace(/(\d)\.(?=\d)/g, "$1-"),
    // 新式 claude-<族>-<代>[-<次>]（sonnet-4-5）；老式把代际放在中间 claude-<代>[-<次>]-<族>（3.x 是这种写法）——也要认，
    // 不认就成了「认不出型号」，输出上限按 0 算，「最高」档的 65536 原样发出去，3.7（64k）、3.5（8k）都被回 400
    modern = text.match(/claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d)(?!\d))?/),
    legacy = modern ? null : text.match(/claude-(\d+)(?:-(\d)(?!\d))?-(opus|sonnet|haiku|fable|mythos)/),
    family = modern ? modern[1] : legacy?.[3],
    version = modern ? Number(modern[2]) + Number(modern[3] || 0) / 10 : legacy ? Number(legacy[1]) + Number(legacy[2] || 0) / 10 : 0;
  // 老模型的输出上限：3.0 是 4096、3.5 是 8192（Opus 3 也是 4096，要先判代际），Opus 4 / 4.1 是 32k，4.x 其余与 3.7 是 64k；
  // 4.6 起不收这个上限（0 即不收缩）。点号已归一化、仍认不出族名的（中转别名、认不出的型号）按最老的算、取 3.5 的 8192——
  // 认成「无上限」会把默认的 32000 原样发出去，3.5 上是 400
  let output = 8192;
  if (family) {
    if (version >= 4.6) output = 0;
    else if (version < 3.5) output = 4096;
    else if (version < 3.7) output = 8192;
    else output = family === "opus" && version < 4.5 ? 32000 : 64000;
  }
  return {
    adaptive: version >= 4.6,
    noSampling: version >= 4.7,
    thinksByDefault: version >= 5,
    xhigh: version >= 4.7,
    // 思考从 3.7 起才有：更老的带上 thinking 就是 400；认不出族名的按最老的算
    noThinking: version < 3.7,
    output,
    version
  };
}
// Base URL 可以填到根、到 /v1 或到 /v1/messages，都归到根再拼
function anthropicEndpoint(baseUrl, suffix = "/v1/messages") {
  const url = new URL(String(baseUrl || "").trim());
  if (!/^https?:$/.test(url.protocol)) throw Error("Base URL 只支持 http 或 https");
  url.pathname = `${url.pathname.replace(/\/+$/, "").replace(/\/v1(\/messages)?$/i, "")}${suffix}`;
  return url.href;
}
function anthropicHeaders(apiKey) {
  return { "Content-Type": "application/json", "x-api-key": String(apiKey || ""), "anthropic-version": ANTHROPIC_VERSION };
}
// 用户消息里的一段内容换成内容块：文字、图片（data: 或 http 地址）、PDF（按文件名认）；别的文件只能以一行说明代替
function anthropicUserBlocks(content) {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];
  const blocks = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "text") {
      // 页面标的缓存点（这一问的首段）原样带过去
      if (part.text)
        blocks.push({ type: "text", text: String(part.text), ...(part.cache_control ? { cache_control: { type: "ephemeral" } } : {}) });
    } else if (part.type === "image_url") {
      const url = String(part.image_url?.url || ""),
        data = url.match(/^data:([^;,]+);base64,(.*)$/s);
      if (data) blocks.push({ type: "image", source: { type: "base64", media_type: data[1], data: data[2] } });
      else if (/^https?:\/\//i.test(url)) blocks.push({ type: "image", source: { type: "url", url } });
    } else if (part.type === "file") {
      const name = String(part.file?.filename || "");
      if (/\.pdf$/i.test(name) && part.file?.file_data)
        blocks.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: String(part.file.file_data) } });
      else blocks.push({ type: "text", text: `[附件 ${name || "文件"}：此接口不接受该格式的原件]` });
    }
  }
  return blocks;
}
// OpenAI 格式的请求体 → Messages API 的请求体。system 单列；user / assistant 交替，相邻同角色并成一条（工具结果与紧接的补言都进同一条 user）；
// 助手一轮里的思考块原样带回（带工具调用的那一轮，Anthropic 要求回传）；空的 assistant 略去
function anthropicRequest(payload) {
  const system = [],
    messages = [];
  const push = (role, blocks) => {
    if (!blocks.length) return;
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else messages.push({ role, content: blocks });
  };
  for (const message of payload.messages || []) {
    const role = message?.role;
    if (role === "system") {
      const text =
        typeof message.content === "string"
          ? message.content
          : anthropicUserBlocks(message.content)
              .map(b => ("text" in b && b.text) || "")
              .join("\n");
      if (text) system.push(text);
    } else if (role === "user") push("user", anthropicUserBlocks(message.content));
    else if (role === "assistant") {
      const blocks = [];
      // 思考块按原样、原次序回传；被遮蔽的（redacted_thinking）只有一段密文，同样要回传，少了它带工具调用的那一轮会被拒。
      // 字是空的也照回：4.7 起思绪可不回（摘要也可能是空的），5.5 一代工具之间还夹着空的进度块，只剩签名；漏掉一块，签名与次序对不上就是 400
      for (const block of Array.isArray(message.thinking_blocks) ? message.thinking_blocks : [])
        if (block?.redacted) blocks.push({ type: "redacted_thinking", data: block.redacted });
        else if (typeof block?.thinking === "string" && block.signature)
          blocks.push({ type: "thinking", thinking: block.thinking, signature: block.signature });
      const text = typeof message.content === "string" ? message.content : "";
      if (text.trim()) blocks.push({ type: "text", text });
      for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
        let input = {};
        try {
          input = JSON.parse(call.function?.arguments || "{}");
        } catch {}
        blocks.push({
          type: "tool_use",
          id: call.id,
          name: call.function?.name || "",
          input: input && typeof input === "object" ? input : {}
        });
      }
      push("assistant", blocks);
    } else if (role === "tool")
      push("user", [{ type: "tool_result", tool_use_id: message.tool_call_id, content: String(message.content ?? "") }]);
  }
  if (!messages.length || messages[0].role !== "user") messages.unshift({ role: "user", content: [{ type: "text", text: "（接上文）" }] });
  const raw = String(payload.reasoning_effort || "").toLowerCase(),
    level = raw && raw !== "none" && raw !== "off" ? raw : "",
    generation = anthropicGeneration(payload.model),
    maxTokens = Math.max(16, Number(payload.max_tokens) || 32000);
  const body = { model: payload.model, max_tokens: maxTokens, messages, stream: true };
  // 提示缓存：系统提示末尾一处（工具定义连同系统提示，最稳的一段）；这一问的首段一处（页面标的，见上，跨答从这里接）；
  // 上一次请求的末尾、这一次的末尾各一处——Anthropic 只从断点往回找约 20 块，一轮并行调了十来件工具，光凭这一次的末尾就找不着上一轮了。
  // 一共四处，正是上限。太短的前缀不缓存也不报错；思考块上不能放标记，往前找
  if (system.length) body.system = [{ type: "text", text: system.join("\n\n"), cache_control: { type: "ephemeral" } }];
  const markTail = message => {
    const block = [...(message?.content || [])].reverse().find(block => block.type !== "thinking" && block.type !== "redacted_thinking");
    if (block) block.cache_control = { type: "ephemeral" };
  };
  markTail(messages[messages.findLastIndex(message => message.role === "assistant") - 1]);
  markTail(messages.at(-1));
  if (generation.adaptive) {
    if (level || generation.thinksByDefault)
      body.thinking = { type: "adaptive", ...(generation.noSampling ? { display: "summarized" } : {}) };
    // effort 只认 low…max；4.6 还没有 xhigh
    if (level) body.output_config = { effort: level === "minimal" ? "low" : level === "xhigh" && !generation.xhigh ? "high" : level };
    if (!generation.noSampling && !body.thinking && payload.temperature !== undefined)
      body.temperature = Math.max(0, Math.min(1, Number(payload.temperature)));
  } else {
    // 预算得给正文留出 4096，连同正文不过这一代的输出上限（「最高」档的 65536 放在 64k 的模型上就是 400）
    const ceiling = generation.output || Infinity,
      budget = level && !generation.noThinking ? Math.min(ANTHROPIC_BUDGETS[level] || 8192, ceiling - 4096) : 0;
    // 不开思考也不能超这一代的上限：默认的 32000 放在 3.5 上同样是 400
    body.max_tokens = Math.min(maxTokens, ceiling);
    // 开了思考 temperature 只能是 1：不传
    if (budget) {
      body.thinking = { type: "enabled", budget_tokens: budget };
      body.max_tokens = Math.min(Math.max(maxTokens, budget + 4096), ceiling);
    } else if (payload.temperature !== undefined) body.temperature = Math.max(0, Math.min(1, Number(payload.temperature)));
  }
  if (Array.isArray(payload.tools) && payload.tools.length)
    body.tools = payload.tools.map(tool => ({
      name: tool.function?.name || "",
      description: tool.function?.description || "",
      input_schema: tool.function?.parameters || { type: "object", properties: {} }
    }));
  return body;
}
// 结束原因换成 chat.completions 的说法；认不出的（refusal、pause_turn……）原样交给页面，由它的白名单判是不是半途被掐（见 finishFault），
// 不一概说成 stop——那样拒答、被掐的半截话都冒充写完了
const ANTHROPIC_FINISH = {
  end_turn: "stop",
  stop_sequence: "stop",
  tool_use: "tool_calls",
  max_tokens: "length",
  model_context_window_exceeded: "context_length"
};
// Messages API 的事件流 → OpenAI 风格的 SSE 分块（data: {...}\n\n，末尾 [DONE]）。
// text_delta → content，thinking_delta → reasoning_content，tool_use 块 → tool_calls（按出现顺序编号），思考块收尾时整块带上签名
// 作 thinking_block 交给页面（带工具调用的那一轮要回传；被遮蔽的那种只有密文，记作 redacted）；message_delta 里的用量换成 usage
function anthropicToOpenAiStream(model = "") {
  let tools = 0;
  const blocks = new Map(),
    usage = { prompt_tokens: 0, completion_tokens: 0 };
  return translateSse(model, (out, data, name) => {
    if (name === "message_start") {
      const u = data.message?.usage || {};
      usage.prompt_tokens =
        Number(u.input_tokens || 0) + Number(u.cache_read_input_tokens || 0) + Number(u.cache_creation_input_tokens || 0);
      usage.prompt_tokens_details = { cached_tokens: Number(u.cache_read_input_tokens || 0) };
      if (data.message?.model) out.model = data.message.model;
    } else if (name === "content_block_start") {
      const block = { ...(data.content_block || {}), text: "", json: "", signature: "" };
      blocks.set(data.index, block);
      if (block.type === "tool_use") {
        block.slot = tools++;
        out.chunk({ tool_calls: [{ index: block.slot, id: block.id, type: "function", function: { name: block.name, arguments: "" } }] });
      }
    } else if (name === "content_block_delta") {
      const block = blocks.get(data.index),
        delta = data.delta || {};
      if (delta.type === "text_delta" && delta.text) out.chunk({ content: delta.text });
      else if (delta.type === "thinking_delta" && delta.thinking) {
        if (block) block.text += delta.thinking;
        out.chunk({ reasoning_content: delta.thinking });
      } else if (delta.type === "input_json_delta" && block) {
        block.json += delta.partial_json || "";
        if (delta.partial_json) out.chunk({ tool_calls: [{ index: block.slot, function: { arguments: delta.partial_json } }] });
      } else if (delta.type === "signature_delta" && block) block.signature += delta.signature || "";
    } else if (name === "content_block_stop") {
      const block = blocks.get(data.index);
      if (block?.type === "thinking" && block.signature)
        out.chunk({ thinking_block: { thinking: block.text, signature: block.signature } });
      else if (block?.type === "redacted_thinking" && block.data) out.chunk({ thinking_block: { redacted: block.data } });
    } else if (name === "message_delta") {
      if (data.usage?.output_tokens !== undefined) usage.completion_tokens = Number(data.usage.output_tokens) || 0;
      const reason = data.delta?.stop_reason,
        finish = reason ? ANTHROPIC_FINISH[reason] || reason : null;
      out.chunk({}, { usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens } }, finish);
    } else if (name === "message_stop") out.done();
    // 流到半途的报错（overloaded_error 最常见）
    else if (name === "error") out.fail([data.error?.type, data.error?.message].filter(Boolean).join("："));
  });
}
// 经 OpenAI 兼容的中转用 Claude：缓存同样要显式标，不标就一分不省（实测原价重发）。中转认 OpenAI 内容段上的 cache_control、照转给 Claude，
// 标法与上面相同——系统提示、这一问的首段（页面标好的，原样留着）、上一次请求的末尾、最后一条。别家模型不加，页面标的也去掉（stripCacheMarks），免得严格的接口不认这个字段
function claudeModel(model) {
  return /claude/i.test(String(model || ""));
}
function markOpenAiCache(messages) {
  const mark = message => {
    if (!message?.content) return message;
    const parts =
      typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content.map(part => ({ ...part }));
    if (parts.length) parts[parts.length - 1].cache_control = { type: "ephemeral" };
    return { ...message, content: parts };
  };
  const last = messages.length - 1,
    previous = messages.findLastIndex(message => message.role === "assistant") - 1;
  return messages.map((message, i) => (i === last || i === previous || (i === 0 && message.role === "system") ? mark(message) : message));
}
function stripCacheMarks(messages) {
  return messages.map(message =>
    Array.isArray(message.content) && message.content.some(part => part?.cache_control)
      ? { ...message, content: message.content.map(({ cache_control, ...part }) => part) }
      : message
  );
}
module.exports = {
  anthropicEndpoint,
  anthropicRequest,
  anthropicToOpenAiStream,
  claudeModel,
  markOpenAiCache,
  stripCacheMarks,
  provider: {
    url: config => anthropicEndpoint(config.baseUrl),
    modelsUrl: config => anthropicEndpoint(config.baseUrl, "/v1/models"),
    headers: config => anthropicHeaders(config.apiKey),
    request: payload => anthropicRequest(payload),
    stream: model => anthropicToOpenAiStream(model),
    // 档位换算成预算或 effort 送出，没有可探的枚举：按型号列（4.7 起多一档 xhigh）
    levels: config =>
      anthropicGeneration(config.model).xhigh ? ["low", "medium", "high", "xhigh", "max"] : ["low", "medium", "high", "max"]
  }
};
