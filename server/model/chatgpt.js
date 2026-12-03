"use strict";
// 言 · ChatGPT 订阅：走 OpenAI 给开源与本机应用开的「Sign in with ChatGPT」——在浏览器里授权，额度记在用户的 ChatGPT 订阅上，
// 请求直发公开的 Responses API（api.openai.com/v1/responses），带言自己的提示与工具，不经 Codex 那一层。
// 与 Anthropic 适配一个路数：页面照旧送 OpenAI 格式，这里把请求换成 Responses 的，事件流再换回 chat.completions 的分块（登记的样子见 index.js 开头）。
// 凭证由桥接保存于存储根下的「ChatGPT 登录.json」，不交给页面、不进页面导出
const http = require("node:http");
const path = require("node:path");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const { jsonRoute, writeAtomic, readJsonFile } = require("../http.js");
const { readLimitedBytes, ERROR_BODY_LIMIT } = require("../web.js");
const { translateSse } = require("./sse.js");
const fetchUpstream = require("./upstream.js");
const { openUrl } = require("../platform.js");

// 两处地址可由环境变量换掉，只为测试：起一个假的授权与接口服务
const AUTH = (process.env.YAN_CHATGPT_AUTH || "https://auth.openai.com").replace(/\/+$/, "");
const API = (process.env.YAN_CHATGPT_API || "https://api.openai.com/v1").replace(/\/+$/, "");
// 令牌的受众：授权、换令牌、换新都带它，固定是公开接口的这个地址
const RESOURCE = "https://api.openai.com/v1";
const SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
// 头一回登录用这个入口登记，回调里发下这台机器自己的 client_id（oaiapp_…），此后都用它
const FIRST_CLIENT = "dynamic_agent_client";
// 换新令牌时回这些，说明这份登录不能再用了：清掉，请用户重新登录；别的（网络、5xx）只是这一回没换成，凭证留着
const DEAD_GRANTS = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused"
]);
// 订阅的模型表按上限读：正常只有几十个名字，超过这个数多半是接口出了毛病、或根本没打算收尾
// （与 server/model/index.js 的 LIST_LIMIT 同一个理由与量级）
const MODELS_LIMIT = 4 * 1024 * 1024;
// 订阅额度那边的几种拒绝，换成用户看得懂的话
const HINTS = {
  subscription_sharing_usage_limit_exceeded: "ChatGPT 订阅给言的额度用完了，可在 ChatGPT 设置 → 用量里查看或调整",
  subscription_sharing_user_not_eligible: "这个 ChatGPT 账号的套餐不能把额度用在别的应用里",
  subscription_sharing_invalid_user: "ChatGPT 的授权已被收回，请到「设置 → 模型」里重新登录",
  subscription_sharing_unsupported_capability: "ChatGPT 订阅不支持这一问里的某样东西（模型、工具或附件）",
  // 桥接直连到了不支持的地区：浏览器走了代理、桥接没走
  unsupported_country_region_territory: "OpenAI 不受理当前地区的连接：请开代理（系统代理或 TUN）后重启桥接再登录"
};

const base64url = buffer => Buffer.from(buffer).toString("base64url");
function jwtClaims(jwt) {
  try {
    return JSON.parse(Buffer.from(String(jwt).split(".")[1], "base64url").toString());
  } catch {
    return {};
  }
}
/** @param {string} code @param {string} message */
function hinted(code, message) {
  return HINTS[code] ? `${HINTS[code]}（${code}）` : message;
}
// 一个页面：授权完回到这里，告诉用户可以关掉
function landing(title, line) {
  const escape = text =>
    String(text).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  title = escape(title);
  line = escape(line);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title} · 言</title><style>html,body{height:100%;margin:0}body{display:grid;place-items:center;background:#fbfaf6;color:#292724;font-family:"Noto Serif SC","Songti SC","STSong",serif}@media(prefers-color-scheme:dark){body{background:#1e1c19;color:#e6e1d6}}main{text-align:center;letter-spacing:.06em}.seal{display:inline-grid;place-items:center;width:34px;height:34px;border:1px solid #9b5540;color:#9b5540;font-size:18px;transform:rotate(-3deg)}h1{margin:18px 0 8px;font-weight:500;font-size:24px}p{margin:0;opacity:.6;font-size:13px}</style></head><body><main><span class="seal">言</span><h1>${title}</h1><p>${line}</p></main></body></html>`;
}

/** @param {{ home: () => string, route?: typeof jsonRoute }} options 存储根 */
module.exports = function createChatgpt({ home, route = jsonRoute }) {
  let accountScope = 0;
  const file = () => path.join(home(), "ChatGPT 登录.json");
  /** @returns {{ hostId?: string, clientId?: string, email?: string, tokens?: { access_token: string, refresh_token: string, id_token?: string, expires_at: number } }} */
  function load() {
    return readJsonFile(file()) || {};
  }
  // 凭证里是 access / refresh token：POSIX 上写的时候就只给本人读写（Windows 没有这套权限位，靠账户隔离）
  const save = data => writeAtomic(file(), JSON.stringify(data, null, 1), false, 0o600);
  /** @param {Record<string, any>} fresh 令牌端点的回应 @param {Record<string, any>} [kept] 先前的那份 */
  const tokensOf = (fresh, kept = {}) => ({
    access_token: fresh.access_token,
    refresh_token: fresh.refresh_token || kept.refresh_token,
    ...(fresh.id_token || kept.id_token ? { id_token: fresh.id_token || kept.id_token } : {}),
    expires_at: Date.now() + (Number(fresh.expires_in) || 3600) * 1000
  });
  async function readOAuthJson(response) {
    const { buffer, truncated } = await readLimitedBytes(response, response.ok ? MODELS_LIMIT : ERROR_BODY_LIMIT);
    if (truncated) throw Object.assign(Error(`OpenAI 授权回话过大（${response.status}）`), { status: 502 });
    try {
      return JSON.parse(buffer.toString("utf8"));
    } catch {
      return {};
    }
  }
  async function tokenRequest(form) {
    const response = await fetchUpstream(`${AUTH}/api/accounts/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...form, resource: RESOURCE }),
      signal: AbortSignal.timeout(20000)
    }).catch(error => {
      throw Object.assign(
        Error(
          `连不上 OpenAI 授权端（${error.cause?.code || error.cause?.message || error.message}）：多半是桥接没走代理，开着代理就重启桥接再试`
        ),
        { status: 502 }
      );
    });
    const data = await readOAuthJson(response);
    if (!response.ok) {
      // 两种样子：OAuth 的 { error: "invalid_grant", error_description }，与接口那种 { error: { code, message } }（地区被拒就是这种）；另有 { detail }
      const nested = data.error && typeof data.error === "object" ? data.error : null,
        code = nested ? nested.code || nested.type : data.error;
      const message = nested?.message || data.error_description || data.detail || code || `换令牌失败（${response.status}）`;
      throw Object.assign(Error(hinted(code, String(message))), { code, status: response.status });
    }
    return data;
  }

  // 换新一次只走一回：几段对话同时开工时不能各拿旧刷新令牌去换（刷新令牌换一次就作废旧的，第二个会被当成重放）
  const refreshing = new Map();
  async function accessToken() {
    const scope = accountScope,
      target = file(),
      auth = load();
    if (!auth.tokens?.access_token) throw Error("还没登录 ChatGPT：到「设置 → 模型」里点「登录」");
    if (auth.tokens.expires_at - Date.now() > 5 * 60 * 1000) return auth.tokens.access_token;
    const before = JSON.stringify(auth),
      key = `${scope}\u0000${target}\u0000${before}`;
    if (refreshing.has(key)) return refreshing.get(key);
    // 换根、退出、重新登录后，旧请求的成功与失效回话都不能动新凭证；同一份凭证仍只换一回。
    const check = () => {
      if (scope !== accountScope || file() !== target || JSON.stringify(load()) !== before)
        throw Object.assign(Error("ChatGPT 的登录或存储位置已变化，请重试"), { status: 400 });
    };
    const refresh = (async () => {
      try {
        const fresh = await tokenRequest({
          grant_type: "refresh_token",
          client_id: auth.clientId,
          refresh_token: auth.tokens.refresh_token
        });
        check();
        save({ ...auth, tokens: tokensOf(fresh, auth.tokens) });
        return fresh.access_token;
      } catch (error) {
        check();
        if (!DEAD_GRANTS.has(error.code)) {
          // 换新失败按「还能不能再试」给状态码：网络、5xx、限流是可重试的一类（502，页面等一等再发）；
          // 其余 4xx 多是要改配置，当场交回，不让页面把 RETRY_DELAYS 排满
          const retryable = !error.status || error.status === 429 || error.status >= 500;
          throw Object.assign(Error(`ChatGPT 的登录凭证没能换新：${error.message}`), { status: retryable ? 502 : 400 });
        }
        const { tokens, ...rest } = auth;
        save(rest);
        throw Error("ChatGPT 的登录已失效，请到「设置 → 模型」里重新登录");
      }
    })().finally(() => refreshing.delete(key));
    refreshing.set(key, refresh);
    return refresh;
  }
  // 缓存键另放进请求头的 session_id：后端照它把请求送到存着前文缓存的那一处，光有请求体里的 prompt_cache_key 一回也不中
  // （2026-10-09 实测：同一前缀隔半分钟再发，带它读到 99%，不带一直是 0）
  async function headers(_config, body) {
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${await accessToken()}`,
      ...(body?.prompt_cache_key ? { session_id: body.prompt_cache_key } : {})
    };
  }

  // 登录：桥接在 127.0.0.1 上临时开一个回调口，用系统浏览器打开授权页；用户点了同意，浏览器带着 code 回到回调口，
  // 桥接拿 code 换令牌、存下，回调口随即关掉。十分钟没回来也关
  let pending = null;
  // 上一次登录失败的原因。原先只挂在 pending 上：回调一失败 pending 就被收掉，status() 便再也读不到
  // （页面 1.5 秒一轮的轮询几乎撞不上 pending 与 error 同时成立的那一瞬），于是「地区被拒」「invalid_grant」
  // 全成了设置页上的一句「未登录」。留到下一次点登录或登录成功为止
  let lastError = null;
  /** @param {string} file */
  const failure = file => (lastError?.file === file ? lastError.text : "");
  function stopPending() {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.server.close();
    pending = null;
  }
  function resetAccountScope() {
    accountScope += 1;
    stopPending();
    lastError = null;
    levelsByModel.clear();
  }
  async function startLogin() {
    resetAccountScope();
    lastError = null;
    const scope = accountScope,
      target = file(),
      auth = load();
    // 本机标识：这一份登录记录首次发起授权前生成，之后沿用保存下的值
    // 须写成 urn:uuid:…，裸的 UUID 授权端不认（invalid ext_agent_host_id）；先前存下的裸 UUID 补上前缀，仍是同一台机器
    if (!auth.hostId?.startsWith("urn:uuid:")) {
      auth.hostId = `urn:uuid:${auth.hostId || randomUUID()}`;
      save(auth);
    }
    const verifier = base64url(randomBytes(32)),
      state = base64url(randomBytes(16)),
      server = http.createServer();
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", () => resolve()));
    if (scope !== accountScope || file() !== target) {
      server.close();
      throw Error("ChatGPT 的登录或存储位置已变化，请重试");
    }
    const redirect = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}/callback`;
    const login = (pending = { server, file: target, error: "", timer: setTimeout(stopPending, 10 * 60 * 1000) });
    server.on("request", async (req, res) => {
      const url = new URL(req.url || "/", redirect);
      if (url.pathname !== "/callback") return res.writeHead(404).end();
      const page = (status, title, line) => {
        res
          .writeHead(status, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
          })
          .end(landing(title, line));
        // 成败都记在这一份存储根上：设置的账号行只读 status()，除了落地页，没有别处能看到原因。
        // 已被新的一次登录顶掉的回调（pending 换了人）不算，否则旧回调的失败会盖到新登录头上
        if (status < 400) lastError = null;
        else if (login.error && pending === login) lastError = { file: login.file, text: login.error };
        if (pending === login) stopPending();
      };
      if (url.searchParams.get("state") !== state) return res.writeHead(400).end();
      if (pending !== login || file() !== target) return page(409, "没有登录", "ChatGPT 的登录或存储位置已变化，请重试");
      const code = url.searchParams.get("code");
      if (!code) {
        login.error = url.searchParams.get("error_description") || url.searchParams.get("error") || "授权未完成";
        return page(400, "没有登录", login.error);
      }
      try {
        const current = load(),
          before = JSON.stringify(current),
          clientId = url.searchParams.get("client_id") || current.clientId || "";
        const fresh = await tokenRequest({
          grant_type: "authorization_code",
          code,
          client_id: clientId,
          code_verifier: verifier,
          redirect_uri: redirect
        });
        if (pending !== login || file() !== target || JSON.stringify(load()) !== before)
          return page(409, "没有登录", "ChatGPT 的登录或存储位置已变化，请重试");
        save({ ...current, clientId, email: jwtClaims(fresh.id_token).email || "", tokens: tokensOf(fresh) });
        page(200, "已登录", "回到言即可，此页可以关掉");
      } catch (error) {
        login.error = error.message;
        page(400, "没有登录", error.message);
      }
    });
    const query = new URLSearchParams({
      client_id: auth.clientId || FIRST_CLIENT,
      response_type: "code",
      redirect_uri: redirect,
      scope: SCOPE,
      resource: RESOURCE,
      state,
      nonce: base64url(randomBytes(16)),
      code_challenge_method: "S256",
      code_challenge: base64url(createHash("sha256").update(verifier).digest()),
      ext_agent_host_id: auth.hostId,
      ...(auth.clientId ? {} : { agent_name_hint: "言" })
    });
    const url = `${AUTH}/api/accounts/authorize?${query}`;
    if (!process.env.YAN_CHATGPT_AUTH) openUrl(url);
    return { url };
  }
  function status() {
    const auth = load();
    const login = pending?.file === file() ? pending : null;
    return {
      signedIn: !!auth.tokens?.refresh_token,
      email: auth.email || "",
      pending: !!login,
      // 失败原因留到下一次点登录或登录成功：页面那一行才写得出「为什么没登进去」
      error: login?.error || (auth.tokens?.refresh_token ? "" : failure(file()))
    };
  }
  // 退出：先清本机令牌，再尝试向授权端吊销刷新令牌；登记的 client_id 与本机标识留着
  async function logout() {
    resetAccountScope();
    const auth = load();
    if (!auth.tokens) return status();
    // 先在本机退出，立即使在途换新失效；等远端吊销期间若又登录或换根，不再回写旧状态。
    const { tokens, ...rest } = auth;
    save(rest);
    try {
      const config = await readOAuthJson(
        await fetchUpstream(`${AUTH}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(10000) })
      );
      if (config.revocation_endpoint) {
        const response = await fetchUpstream(config.revocation_endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: auth.tokens.refresh_token, token_type_hint: "refresh_token", client_id: auth.clientId || "" }),
          signal: AbortSignal.timeout(10000)
        });
        await response.body?.cancel().catch(() => {});
      }
    } catch {}
    return status();
  }

  // 模型表：用户这个账号可用的那几个（visibility 为 list 的），记下各自认的思考档位，探档位时照表回、不必真发一趟
  const levelsByModel = new Map();
  async function models(signal = null) {
    const scope = accountScope,
      target = file();
    signal?.throwIfAborted();
    // 模型表按 client_version 筛：各模型标着 Codex 客户端的最低版本（它自己的 apply_patch 之类工具要新版才有），不带就按旧版给，最新的几个看不到。
    // 言不靠 Codex 客户端的那些功能，这些模型直接调用也放行，所以带一个足够大的版本号，即「不按客户端版本筛」
    const response = await fetchUpstream(`${API}/models?client_version=999.0.0`, {
      headers: await headers(),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000)
    });
    // 表按上限读（与 server/model/index.js 的 LIST_LIMIT 同一个理由与量级）：超大或源源不断的 JSON 不能整份进内存；
    // 非成功的回话只要开头那句，另用小预算，读完即掐
    const { buffer, truncated } = await readLimitedBytes(response, response.ok ? MODELS_LIMIT : ERROR_BODY_LIMIT),
      raw = new TextDecoder().decode(buffer);
    let data = /** @type {any} */ ({});
    if (!truncated)
      try {
        data = JSON.parse(raw);
      } catch {}
    if (!response.ok) {
      const preview = truncated ? raw.trim().slice(0, 200) : "";
      throw Error(hinted(data.error?.code, data.error?.message || `列模型失败（${response.status}）${preview ? `：${preview}` : ""}`));
    }
    if (truncated) throw Error(`模型列表过大（超过 ${MODELS_LIMIT / 1024 / 1024} MB），不再往下读`);
    const list = (Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : []).filter(
      m => m && (m.visibility === undefined || m.visibility === "list")
    );
    signal?.throwIfAborted();
    if (scope !== accountScope || file() !== target) throw Error("ChatGPT 的登录或存储位置已变化，请重试");
    levelsByModel.clear();
    for (const m of list) {
      const levels = (m.supported_reasoning_levels || []).map(level => level?.effort || level).filter(Boolean);
      if (levels.length) levelsByModel.set(m.slug || m.id, levels);
    }
    return list.map(m => m.slug || m.id).filter(Boolean);
  }
  const levels = model => levelsByModel.get(model) || [];

  const routes = {
    "POST /api/chatgpt/login": route(startLogin),
    "POST /api/chatgpt/status": route(status),
    "POST /api/chatgpt/logout": route(logout)
  };
  const provider = {
    needsBaseUrl: false,
    url: () => `${API}/responses`,
    headers: (config, body) => headers(config, body),
    request: payload => responsesRequest(payload),
    stream: model => responsesToOpenAiStream(model),
    models: (_config, signal) => models(signal),
    levels: config => levels(config.model)
  };
  return { provider, routes, resetAccountScope };
};

function inputParts(content) {
  if (typeof content === "string") return content ? [{ type: "input_text", text: content }] : [];
  const parts = [];
  for (const part of Array.isArray(content) ? content : []) {
    if (part?.type === "text" && part.text) parts.push({ type: "input_text", text: String(part.text) });
    else if (part?.type === "image_url" && part.image_url?.url) parts.push({ type: "input_image", image_url: part.image_url.url });
    else if (part?.type === "file") {
      const name = String(part.file?.filename || "");
      if (/\.pdf$/i.test(name) && part.file?.file_data)
        parts.push({ type: "input_file", filename: name, file_data: `data:application/pdf;base64,${part.file.file_data}` });
      else parts.push({ type: "input_text", text: `[附件 ${name || "文件"}：此接口不接受该格式的原件]` });
    }
  }
  return parts;
}
// OpenAI chat 请求体 → Responses 请求体：system 并进 instructions，工具调用与结果成对换成 function_call / function_call_output。
// 订阅这条路要 store: false、stream: true；temperature、max_output_tokens 不传
function responsesRequest(payload) {
  const system = [],
    input = [];
  for (const message of payload.messages || []) {
    if (message.role === "system")
      system.push(
        typeof message.content === "string"
          ? message.content
          : inputParts(message.content)
              .map(p => p.text || "")
              .join("\n")
      );
    else if (message.role === "user") {
      const content = inputParts(message.content);
      if (content.length) input.push({ type: "message", role: "user", content });
    } else if (message.role === "assistant") {
      // 带工具调用的那一轮的思考（加密原件，页面经 thinking_blocks 带回）：放在调用之前送回，模型接着想时记得为什么调这件工具。
      // store 为 false，不能带 id——后端不存这一条，带了反倒说找不到
      for (const block of message.thinking_blocks || [])
        if (block?.signature)
          input.push({
            type: "reasoning",
            summary: block.thinking ? [{ type: "summary_text", text: block.thinking }] : [],
            encrypted_content: block.signature
          });
      const text = typeof message.content === "string" ? message.content : "";
      if (text.trim()) input.push({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
      for (const call of message.tool_calls || [])
        input.push({
          type: "function_call",
          call_id: call.id,
          name: call.function?.name || "",
          arguments: call.function?.arguments || "{}"
        });
    } else if (message.role === "tool")
      input.push({ type: "function_call_output", call_id: message.tool_call_id, output: String(message.content ?? "") });
  }
  const effort = String(payload.reasoning_effort || "").toLowerCase();
  const body = {
    model: payload.model,
    instructions: system.join("\n\n") || "You are a helpful assistant.",
    input,
    reasoning: { summary: "auto", ...(effort && effort !== "none" ? { effort } : {}) },
    include: ["reasoning.encrypted_content"],
    store: false,
    stream: true
  };
  // 缓存键由型号与第一条送往上游的用户内容决定；任一变化时重新计算
  const opening = input.find(item => item.role === "user");
  if (opening)
    body.prompt_cache_key = createHash("sha256")
      .update(`${payload.model}\n${JSON.stringify(opening.content)}`)
      .digest("hex")
      .slice(0, 32);
  if (Array.isArray(payload.tools) && payload.tools.length) {
    body.tools = payload.tools.map(tool => ({
      type: "function",
      name: tool.function?.name || "",
      description: tool.function?.description || "",
      parameters: tool.function?.parameters || { type: "object", properties: {} },
      strict: false
    }));
    body.tool_choice = "auto";
    body.parallel_tool_calls = true;
  }
  return body;
}
// Responses 事件流 → OpenAI 风格的 SSE 分块：正文、思考摘要、函数调用（按出现顺序编号）、收尾的用量与结束原因
function responsesToOpenAiStream(model = "") {
  let summaries = 0;
  const calls = new Map();
  return translateSse(model, (out, data) => {
    const type = data.type,
      item = data.item;
    if (type === "response.output_text.delta" && data.delta) out.chunk({ content: data.delta });
    else if (type === "response.reasoning_summary_part.added" && summaries++) out.chunk({ reasoning_content: "\n\n" });
    else if (type === "response.reasoning_summary_text.delta" && data.delta) out.chunk({ reasoning_content: data.delta });
    else if (type === "response.output_item.added" && item?.type === "function_call") {
      const call = { slot: calls.size, streamed: false };
      calls.set(item.id, call);
      out.chunk({ tool_calls: [{ index: call.slot, id: item.call_id, type: "function", function: { name: item.name, arguments: "" } }] });
    } else if (type === "response.function_call_arguments.delta" && calls.has(data.item_id) && data.delta) {
      calls.get(data.item_id).streamed = true;
      out.chunk({ tool_calls: [{ index: calls.get(data.item_id).slot, function: { arguments: data.delta } }] });
    } else if (type === "response.output_item.done" && item?.type === "function_call" && calls.has(item.id) && !calls.get(item.id).streamed)
      out.chunk({ tool_calls: [{ index: calls.get(item.id).slot, function: { arguments: item.arguments || "{}" } }] });
    // 思考整段收尾：加密原件作 thinking_block 交给页面（signature 一栏装它），这一轮带工具调用时页面原样带回
    else if (type === "response.output_item.done" && item?.type === "reasoning" && item.encrypted_content)
      out.chunk({
        thinking_block: { thinking: (item.summary || []).map(part => part.text || "").join("\n\n"), signature: item.encrypted_content }
      });
    else if (type === "response.completed" || type === "response.incomplete") {
      const u = data.response?.usage || {},
        // 没写完（incomplete）的原因：到输出上限即 length；内容拦截之类原样交给页面，由它判作半途被掐，不冒充写完
        cut = type === "response.incomplete" ? data.response?.incomplete_details?.reason || "incomplete" : "",
        finish = !cut ? (calls.size ? "tool_calls" : "stop") : cut === "max_output_tokens" ? "length" : cut;
      const usage = {
        prompt_tokens: Number(u.input_tokens) || 0,
        completion_tokens: Number(u.output_tokens) || 0,
        total_tokens: Number(u.total_tokens) || 0,
        prompt_tokens_details: { cached_tokens: Number(u.input_tokens_details?.cached_tokens) || 0 }
      };
      out.chunk({}, { usage }, finish);
      out.done();
    } else if (type === "response.failed" || type === "error") {
      const error = type === "error" ? data.error || data : data.response?.error;
      out.fail(hinted(error?.code, error?.message));
    }
  });
}
module.exports.hinted = hinted;
module.exports.responsesRequest = responsesRequest;
module.exports.responsesToOpenAiStream = responsesToOpenAiStream;
