// 桥接自己发出的请求都带上「桥接转出」的标记（OUTBOUND_MARK，见 server/web.js）：baseUrl 被配成桥接自己的受信接口时，
// server.js 靠这个标记载的请求拒绝掉，模型就不能借转发与列模型绕过请示、把桥接当跳板。
// 这里替掉 globalThis.fetch，截下真正发出去的那次请求的头：对话（handleChat）与列模型（listModels）两处都要带，原有的鉴权头不能丢
import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable, Writable } from "node:stream";
import { createRequire } from "node:module";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { OUTBOUND_MARK } = require("../../server/web.js");
const createModel = require("../../server/model/index.js");
const model = createModel({ home: () => "test/.tmp/model-outbound-mark" });
const chat = model.routes["POST /api/chat"],
  models = model.routes["POST /api/models"];

// 上游的回应由每件用例自己换掉；截下来的请求头留在 sent 里
let answer = null,
  sent = null;
globalThis.fetch = async (url, init) => {
  sent = { url: String(url), headers: /** @type {any} */ (init?.headers) || {}, bytes: Buffer.byteLength(init?.body || "") };
  return answer();
};

const openai = { baseUrl: "http://relay.test/v1", model: "gpt-x", apiKey: "sk-test" };
const anthropic = { api: "anthropic", baseUrl: "http://relay.test", model: "claude-sonnet-4-5", apiKey: "sk-ant" };
// 一份一看就是事件流的回应：判开头只认第一个字节 d，之后原样往下交，对话这条路边到边就完了
const eventStream = () =>
  new Response('data: {"choices":[{"delta":{"content":"好"}}]}\n\ndata: [DONE]\n\n', {
    headers: { "content-type": "text/event-stream" }
  });

// 假响应：要能收完整条流（source.pipe(res)），所以是一只真的 Writable
class Res extends Writable {
  constructor() {
    super();
    this.headersSent = false;
    this.status = 0;
    this.headers = {};
    this.chunks = [];
  }
  setHeader(name, value) {
    this.headers[String(name).toLowerCase()] = value;
  }
  writeHead(status, headers = {}) {
    this.status = status;
    for (const [name, value] of Object.entries(headers)) this.setHeader(name, value);
    this.headersSent = true;
    return this;
  }
  _write(chunk, encoding, done) {
    this.chunks.push(Buffer.from(chunk));
    done();
  }
  get text() {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

async function ask(profile, content = "你好") {
  const res = new Res();
  const body = { profile, messages: [{ role: "user", content }] };
  await chat(Readable.from([Buffer.from(JSON.stringify(body))]), res);
  return res;
}
async function list(profile, kind = "") {
  const res = new Res();
  await models(Readable.from([Buffer.from(JSON.stringify({ profile, kind }))]), res);
  return res;
}

test("对话发往上游时带上标记，Bearer 鉴权头照旧在", async () => {
  answer = eventStream;
  const res = await ask(openai);
  assert.equal(res.status, 200);
  assert.equal(sent.headers[OUTBOUND_MARK], "1", `出站的对话请求要带 ${OUTBOUND_MARK}`);
  assert.equal(sent.headers.Authorization, "Bearer sk-test", "加了标记不能把原来的鉴权头挤掉");
  assert.equal(sent.headers["Content-Type"], "application/json; charset=utf-8");
});

test("模型对话直连可送超过普通接口上限的消息", async () => {
  answer = eventStream;
  const res = await ask(openai, "字".repeat(6 * 1024 * 1024));
  assert.equal(res.status, 200, res.text);
  assert.ok(sent.bytes > 16 * 1024 * 1024, "假上游确实收到了超过 16 MB 的内容");
});

test("对话走 Anthropic 那路时也带上标记，x-api-key 与版本头照旧在", async () => {
  answer = eventStream;
  const res = await ask(anthropic);
  assert.equal(res.status, 200);
  assert.equal(sent.url, "http://relay.test/v1/messages");
  assert.equal(sent.headers[OUTBOUND_MARK], "1");
  assert.equal(sent.headers["x-api-key"], "sk-ant");
  assert.equal(sent.headers["anthropic-version"], "2023-06-01");
});

test("列模型发往上游时带上标记，鉴权头照旧在", async () => {
  answer = () =>
    new Response(JSON.stringify({ data: [{ id: "gpt-x" }, { id: "gpt-y" }] }), { headers: { "content-type": "application/json" } });
  const res = await list(openai);
  assert.equal(res.status, 200);
  assert.match(sent.url, /\/v1\/models$/);
  assert.equal(sent.headers[OUTBOUND_MARK], "1", `出站的列模型请求要带 ${OUTBOUND_MARK}`);
  assert.equal(sent.headers.Authorization, "Bearer sk-test");
  assert.deepEqual(JSON.parse(res.text).models, ["gpt-x", "gpt-y"]);
});

test("没填 API Key 的配置也带标记：标记不靠鉴权头顺路带上", async () => {
  answer = eventStream;
  await ask({ baseUrl: "http://relay.test/v1", model: "gpt-x" });
  assert.equal(sent.headers[OUTBOUND_MARK], "1");
  assert.equal("Authorization" in sent.headers, false, "没填 Key 就不该凭空多出一个鉴权头");
});

test("生图与对话共用模型的出站边界，鉴权照旧", async () => {
  answer = () => new Response(JSON.stringify({ data: [{ b64_json: "iVBORw0KGgo=" }] }));
  const res = new Res();
  await model.routes["POST /api/image"](Readable.from([Buffer.from(JSON.stringify({ profile: openai, prompt: "一片山水" }))]), res);
  assert.equal(res.status, 200, res.text);
  assert.equal(sent.headers[OUTBOUND_MARK], "1");
  assert.equal(sent.headers.Authorization, "Bearer sk-test");
  assert.match(JSON.parse(res.text).images[0].data, /^data:image\/png;base64,/);
});

test("订阅自有的列模型请求也经过共同出口", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "yan-model-outbound-"));
  writeFileSync(
    path.join(home, "ChatGPT 登录.json"),
    JSON.stringify({ tokens: { access_token: "test-access", refresh_token: "test-refresh", expires_at: Date.now() + 3600e3 } })
  );
  try {
    const subscribed = createModel({ home: () => home }),
      res = new Res();
    answer = () => new Response(JSON.stringify({ data: [{ slug: "test-model", visibility: "list" }] }));
    await subscribed.routes["POST /api/models"](Readable.from([Buffer.from(JSON.stringify({ profile: { api: "chatgpt" } }))]), res);
    assert.equal(res.status, 200, res.text);
    assert.equal(sent.headers[OUTBOUND_MARK], "1");
    assert.equal(sent.headers.Authorization, "Bearer test-access");
    assert.deepEqual(JSON.parse(res.text).models, ["test-model"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
