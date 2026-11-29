"use strict";
// 言 · 生图（设置 → 专司）：只接 OpenAI 兼容的 /images/generations。硅基流动的参数名不同（image_size、batch_size），交回 images[].url；
// OpenAI 系交回 data[].url 或 data[].b64_json。不论网址（硅基流动的一小时就失效）还是 base64，一律在这里取成 data: 地址交给页面，页面收进卷宗
const { sendJson, readJson, requestSignal, stamp } = require("../http.js");
const { readLimitedBytes, fetchPublicResponse } = require("../web.js");
const fetchUpstream = require("./upstream.js");
const openai = require("./openai.js");

const IMAGE_LIMIT = 40 * 1024 * 1024;
// 整份回话的上限：图以 b64 交回时本就不小（一张 40 MB 的原件编码后约 54 MB），但也不能不设上限——
// 接口源源不断地回，整份进内存就能把桥接撑死（与模型列表、MCP 消息同一个理由）
const RESULT_LIMIT = 64 * 1024 * 1024;

function imagesUrl(baseUrl) {
  const url = new URL(String(baseUrl || "").trim());
  if (!/^https?:$/.test(url.protocol)) throw Error("Base URL 只支持 http 或 https");
  if (!/\/images\/generations\/?$/i.test(url.pathname))
    url.pathname = `${url.pathname.replace(/\/chat\/completions\/?$/i, "").replace(/\/$/, "")}/images/generations`;
  return url.href;
}
// 头几个字节认格式：接口报的类型常是 application/octet-stream，b64_json 干脆不报
function sniff(bytes) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP") return "image/webp";
  if (bytes.subarray(0, 3).toString() === "GIF") return "image/gif";
  return "";
}
async function fetchImage(raw, signal, allowLoopback = false) {
  if (raw.startsWith("data:")) return raw;
  const url = new URL(raw);
  if (!/^https?:$/.test(url.protocol)) throw Error("接口交回的图片地址无效");
  // 与其它公网请求同一条路：地址门禁、逐跳复检、带上出站标记。中转交回的网址可以是本机或内网，
  // 裸 fetch 就等于让桥接替它去取（桥接的受信接口对无标记的本机请求是放行的）。
  // 上游在本机时（用户配的本地生图服务）放行回环——它回的本机地址是正常的，与 http_request 同规矩
  const { response } = await fetchPublicResponse(url.href, { timeout: 60000, signal, allowLoopback });
  if (!response.ok) {
    // 这份正文不采用：当场取消，别让连接挂着
    await response.body?.cancel().catch(() => {});
    throw Error(`取图失败：${response.status}`);
  }
  // 边读边计：超过上限就停下，不先把整份收进内存再判
  const { buffer: bytes, truncated } = await readLimitedBytes(response, IMAGE_LIMIT);
  if (truncated) throw Error("图片过大");
  const type = String(response.headers.get("content-type") || "")
      .split(";")[0]
      .trim(),
    guessed = sniff(bytes);
  // 只收图：认得出格式头、或接口明说是 image/*；别的（被投毒的网址回一段 JSON、一段文本）不当图
  if (!guessed && !type.startsWith("image/")) throw Error("接口交回的地址不是图片");
  return `data:${guessed || type};base64,${bytes.toString("base64")}`;
}

function isLocalUpstream(baseUrl) {
  try {
    const host = new URL(String(baseUrl || "").trim()).hostname.toLowerCase();
    return host === "localhost" || /^127(?:\.\d{1,3}){3}$/.test(host) || host === "[::1]" || host === "0.0.0.0";
  } catch {
    return false;
  }
}

/** @param {{ resolveProfile: Function, upstreamError: (response: Response) => Promise<string> }} options */
module.exports = function createImage({ resolveProfile, upstreamError }) {
  async function handleImage(req, res) {
    const gone = requestSignal(res);
    try {
      const body = await readJson(req),
        { config } = resolveProfile(body.profile, true),
        prompt = String(body.prompt || "").trim(),
        size = /^\d{2,5}x\d{2,5}$/.test(String(body.size || "")) ? String(body.size) : "";
      if (!prompt) throw Error("缺少画面描述");
      // 上游在本机（用户配的本地生图服务）：它交回的本机地址是正常的，取图时放行回环；
      // 公网中转交回本机、内网地址的一律不信——那是借桥接打本机；按解析后的主机名判，防 localhost.attacker.com 混过
      const localUpstream = isLocalUpstream(config.baseUrl),
        request = openai.SILICONFLOW(config)
          ? { model: config.model, prompt, batch_size: 1, ...(size ? { image_size: size } : {}) }
          : { model: config.model, prompt, n: 1, ...(size ? { size } : {}) };
      console.log(`${stamp()} → ${config.model}：生图${size ? ` ${size}` : ""}`);
      const response = await fetchUpstream(imagesUrl(config.baseUrl), {
        method: "POST",
        headers: openai.headers(config),
        body: JSON.stringify(request),
        signal: AbortSignal.any([gone, AbortSignal.timeout(300000)])
      }).catch(error => {
        throw Object.assign(Error(`连不上生图接口：${error.cause?.code || error.cause?.message || error.message}`), { status: 502 });
      });
      if (!response.ok) throw Object.assign(Error(await upstreamError(response)), { status: response.status });
      const { buffer, truncated } = await readLimitedBytes(response, RESULT_LIMIT);
      if (truncated) throw Object.assign(Error(`生图接口的回话过大（超过 ${RESULT_LIMIT / 1024 / 1024} MB），不再往下读`), { status: 502 });
      const data = /** @type {any} */ (JSON.parse(new TextDecoder().decode(buffer))),
        items = Array.isArray(data.images) ? data.images : Array.isArray(data.data) ? data.data : [];
      const images = await Promise.all(
        items.map(async item => ({
          data: item?.b64_json
            ? (bytes => `data:${sniff(bytes) || "image/png"};base64,${item.b64_json}`)(
                Buffer.from(String(item.b64_json).slice(0, 64), "base64")
              )
            : await fetchImage(String(item?.url || ""), gone, localUpstream),
          ...(item?.revised_prompt ? { revised: String(item.revised_prompt) } : {})
        }))
      );
      if (!images.length) throw Error("生图接口没交回图片");
      console.log(`${stamp()} ← ${config.model}：生图 ${images.length} 幅`);
      sendJson(res, 200, { images });
    } catch (error) {
      if (!res.headersSent)
        sendJson(res, error.status >= 400 ? error.status : 400, { error: String(error.message || error).slice(0, 500) });
    }
  }
  return { "POST /api/image": handleImage };
};
