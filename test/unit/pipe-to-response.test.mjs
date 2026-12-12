// 报告 22：大静态资源传到一半、接收端断开，`fs.createReadStream(...).pipe(res)` 不会主动关掉源流，
// 描述符一直挂到进程退出。pipeToResponse 在 res 关闭时把源流也关掉。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { createRequire } from "node:module";

const { pipeToResponse } = createRequire(import.meta.url)("../../server/http.js");

test("接收端首块之后就断开：源文件流随即关掉", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-pipe-")),
    file = path.join(dir, "big.bin"),
    size = 8 * 1024 * 1024;
  fs.writeFileSync(file, Buffer.alloc(size, 7));
  let closed = false;
  const server = http
    .createServer((_req, res) => {
      const source = fs.createReadStream(file, { highWaterMark: 64 * 1024 });
      source.once("close", () => {
        closed = true;
      });
      res.writeHead(200, { "Content-Length": size });
      pipeToResponse(source, res);
    })
    .listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const controller = new AbortController();
  const response = await fetch(`http://127.0.0.1:${server.address().port}/big.bin`, { signal: controller.signal });
  const reader = response.body.getReader();
  await reader.read();
  controller.abort();
  for (let i = 0; i < 100 && !closed; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(closed, true, "源流还开着");
});
