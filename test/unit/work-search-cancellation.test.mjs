import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

function searchFixture() {
  const f = load([
    "work",
    "workSearch",
    "workSetRoot",
    "workSwitch",
    "workLeave",
    `setup: () => {
      const requests = [], statuses = [];
      work.open = true;
      work.root = "C:/old";
      work.mode = "search";
      workPaint = () => statuses.push(work.searchStatus);
      workRefresh = async () => {};
      stageRender = () => {};
      bridge = (path, payload, signal) => new Promise((resolve, reject) => {
        requests.push({ path, payload, signal, resolve, reject });
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      return { requests, statuses };
    }`
  ]);
  return { ...f, ...f.setup() };
}

test("新查询立即中止旧查询，旧请求收尾后清空仍能中止新请求", async () => {
  const f = searchFixture();
  const old = f.workSearch("old"),
    next = f.workSearch("new");
  assert.equal(f.requests[0].signal.reason?.name, "AbortError");
  assert.equal(f.requests[1].signal.aborted, false);
  await old;
  assert.equal(f.work.searchStatus, "正在翻…");

  await f.workSearch("   ");
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[1].signal.reason?.name, "AbortError");
  await next;
  assert.equal(f.work.searchStatus, "");
  assert.deepEqual(f.work.searchRows, []);
  assert.deepEqual(f.statuses, ["正在翻…", "正在翻…", ""]);
});

for (const [name, change] of [
  ["换根", f => f.workSetRoot("C:/new")],
  ["换面", f => f.workSwitch("list")]
]) {
  test(`${name}立即中止旧查询`, async () => {
    const f = searchFixture();
    const old = f.workSearch("old");
    change(f);
    assert.equal(f.requests[0].signal.reason?.name, "AbortError");
    await old;
    assert.equal(f.work.mode, "list");
    assert.ok(f.statuses.every(status => !status.startsWith("目录不可用")));
  });
}

test("折叠搜索面与临时离开工作区都不中止，同一查询仍可交回结果", async () => {
  const f = searchFixture();
  const pending = f.workSearch("needle");
  f.workSwitch("search");
  assert.equal(f.work.collapsed, true);
  f.workLeave();
  assert.equal(f.work.open, false);
  const [request] = f.requests;
  assert.equal(request.signal.aborted, false);
  assert.equal(request.path, "/api/work/search");
  assert.deepEqual(request.payload, { workdir: "C:/old", path: ".", query: "needle", literal: true, limit: 200 });
  request.resolve({ matches: [{ file: "hit.txt", line: 4, text: "needle" }] });
  await pending;
  assert.equal(f.work.searchRows[0].path, "C:/old/hit.txt");
  assert.equal(f.work.searchStatus, "");
});

test("当前查询的真错误与 20 秒超时照旧显示", async t => {
  const timeout = new AbortController();
  t.mock.method(AbortSignal, "timeout", ms => {
    assert.equal(ms, 20000);
    return timeout.signal;
  });
  const f = searchFixture();
  const failed = f.workSearch("bad");
  f.requests[0].reject(Error("目录不存在：."));
  await failed;
  assert.equal(f.statuses.at(-1), "目录不可用：目录不存在：.");

  const slow = f.workSearch("slow");
  timeout.abort(new DOMException("搜索超时", "TimeoutError"));
  await slow;
  assert.equal(f.requests[1].signal.reason?.name, "TimeoutError");
  assert.equal(f.statuses.at(-1), "目录不可用：搜索超时");
});
