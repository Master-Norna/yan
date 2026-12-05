// 请求体上限：默认 16 MB 挡住离谱的大 JSON；确需大载荷的路由（存对话、写文件）显式放宽，不能被默认值误伤。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { createRequire } from "node:module";
import { readJson } from "../../server/http.js";

const createChats = createRequire(import.meta.url)("../../server/chats.js");
const createFiles = createRequire(import.meta.url)("../../server/work/files.js");
const MB = 1024 * 1024;

// 起一个只挂几条路由的本机服务，返回 post 与收尾用的 close
async function serve(routes) {
  const server = http.createServer((req, res) => routes[`POST ${new URL(req.url, "http://x").pathname}`](req, res));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return {
    post: (route, body) => fetch(`http://127.0.0.1:${server.address().port}${route}`, { method: "POST", body }),
    close: () => new Promise(resolve => server.close(resolve))
  };
}

test("默认上限 16 MB：常规大小照常解析，超过即拒", async () => {
  const data = await readJson(Readable.from([Buffer.from(JSON.stringify({ text: "x".repeat(MB) }))]));
  assert.equal(data.text.length, MB);
  await assert.rejects(readJson(Readable.from([Buffer.alloc(16 * MB + 1, 0x20)])), /请求内容过大/);
});

test("存对话显式放宽：十几 MB 的对话照常落盘", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yan-body-chats-"));
  const { routes } = createChats({ chatsHome: () => home });
  const { post, close } = await serve(routes);
  try {
    const text = "x".repeat(17 * MB);
    const body = JSON.stringify({ root: home, savedAt: Date.now(), conversation: { id: "big", title: "大对话", messages: [{ text }] } });
    assert.ok(body.length > 16 * MB, "请求体须超过默认上限，才验得到显式放宽");
    const response = await post("/api/chats/save", body);
    const answer = await response.text();
    assert.equal(response.status, 200, answer);
    assert.ok(fs.statSync(path.join(home, JSON.parse(answer).file)).size > 16 * MB);
  } finally {
    await close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("写文件显式放宽：十几 MB 的正文照常写入", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-body-write-"));
  const file = path.join(dir, "big.txt");
  const routes = createFiles({
    resolveWorkdir: () => dir,
    targetOf: async () => file,
    shownPath: () => "big.txt",
    lockFile: async () => () => {},
    failed: error => error.message
  });
  const { post, close } = await serve(routes);
  try {
    const content = "y".repeat(17 * MB);
    const response = await post("/api/work/write", JSON.stringify({ path: "big.txt", content }));
    const answer = await response.text();
    assert.equal(response.status, 200, answer);
    assert.equal(fs.statSync(file).size, 17 * MB);
  } finally {
    await close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
