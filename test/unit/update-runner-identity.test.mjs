// 报告 19：旧版退出后、目标版绑定之前，另一份言先占了原端口。执行器只比版本：同版异根会被判成本轮启动的那一个，
// 异版的 pid 还会进「要收的名单」。认本轮启动，要连同桥接自己报的启动时刻一起看。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { createRequire } from "node:module";

const { waitStarted } = createRequire(import.meta.url)("../../server/update-runner.js");

test("等本轮启动的桥接：占着原端口的另一份言（同版、先起）不算，迟到的也不进要收的名单", async t => {
  let info = { version: "9.9.9", pid: 4242, startedAt: Date.now() - 60000 };
  const server = http.createServer((_req, res) => res.end(JSON.stringify(info))).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  });
  const port = server.address().port,
    since = Date.now(),
    seen = new Set();
  assert.equal(await waitStarted(port, "9.9.9", 300, seen, since), null);
  assert.equal(seen.size, 0, "另一份言不该进本轮要收的名单");

  // 异版的另一份言同样不算、不进名单
  info = { version: "8.8.8", pid: 4244, startedAt: Date.now() };
  assert.equal(await waitStarted(port, "9.9.9", 300, seen, since), null);
  assert.equal(seen.size, 0);

  // 这一轮真正拉起的桥接：版本对上、启动时刻不早于发起启动那一刻
  info = { version: "9.9.9", pid: 4243, startedAt: Date.now() };
  const up = await waitStarted(port, "9.9.9", 1500, seen, since);
  assert.equal(up?.pid, 4243);
  assert.deepEqual([...seen], [4243]);
});
