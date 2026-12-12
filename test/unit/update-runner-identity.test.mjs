// 报告 19：旧版退出后、目标版绑定之前，另一份言先占了原端口。执行器只比版本：同版异根会被判成本轮启动的那一个，
// 异版的 pid 还会进「要收的名单」。认本轮启动，要看执行器留在安装目录里的一次性口令——启动时刻只是退路。
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { createRequire } from "node:module";

const { waitStarted } = createRequire(import.meta.url)("../../server/update-runner.js");

async function stub(t, initial) {
  let info = initial;
  const server = http.createServer((_req, res) => res.end(JSON.stringify(info))).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  });
  return { port: server.address().port, set: next => (info = next) };
}

test("等本轮启动的桥接：口令对不上的一律不算（同版、同时起的另一份也不进要收的名单）", async t => {
  const { port, set } = await stub(t, {});
  const seen = new Set(),
    token = "本轮口令";
  // 同版、刚起，但报不出这一轮的口令：是占着原端口的另一份言
  set({ version: "9.9.9", pid: 4242, startedAt: Date.now() });
  assert.equal(await waitStarted(port, "9.9.9", 300, seen, Date.now() - 60000, token), null);
  assert.equal(seen.size, 0, "另一份言不该进本轮要收的名单");
  // 报的是别一轮的口令，同样不算
  set({ version: "9.9.9", pid: 4242, startedAt: Date.now(), launchToken: "上一轮的" });
  assert.equal(await waitStarted(port, "9.9.9", 300, seen, 0, token), null);
  assert.equal(seen.size, 0);
  // 这一轮真正拉起的桥接：口令对上、版本对上
  set({ version: "9.9.9", pid: 4243, startedAt: Date.now(), launchToken: token });
  assert.equal((await waitStarted(port, "9.9.9", 1500, seen, 0, token))?.pid, 4243);
  assert.deepEqual([...seen], [4243]);
});

test("口令对上、版本对不上的也算本轮拉起的：要收，但不算起来了", async t => {
  const { port, set } = await stub(t, { version: "8.8.8", pid: 4244, startedAt: Date.now(), launchToken: "本轮口令" });
  const seen = new Set();
  assert.equal(await waitStarted(port, "9.9.9", 300, seen, 0, "本轮口令"), null);
  assert.deepEqual([...seen], [4244], "自己拉起来的这一只回滚时要收掉");
});

test("写不进口令时退回按启动时刻认：先起的另一份不算，迟到的才算", async t => {
  const { port, set } = await stub(t, { version: "9.9.9", pid: 4242, startedAt: Date.now() - 60000 });
  const seen = new Set(),
    since = Date.now();
  assert.equal(await waitStarted(port, "9.9.9", 300, seen, since), null);
  assert.equal(seen.size, 0, "另一份言不该进本轮要收的名单");
  // 异版、但确实是发起启动之后才起的：算本轮拉起的（要收），只是不算起来了
  set({ version: "8.8.8", pid: 4244, startedAt: Date.now() });
  assert.equal(await waitStarted(port, "9.9.9", 300, seen, since), null);
  assert.deepEqual([...seen], [4244]);
  seen.clear();
  // 这一轮真正拉起的桥接：版本对上、启动时刻不早于发起启动那一刻
  set({ version: "9.9.9", pid: 4243, startedAt: Date.now() });
  assert.equal((await waitStarted(port, "9.9.9", 1500, seen, since))?.pid, 4243);
  assert.deepEqual([...seen], [4243]);
});
