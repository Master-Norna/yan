// check_command 有两面：看后台、看定时只是读，结束它、取消它才是动手。守挂了 on: check_command 的，
// 只能拦住真动手的那几次（见 15-tools/00-registry.js 的 sideEffectOf、19-intent/10-store.js 的 keepHook）
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./harness.mjs";

const win = { YAN_PROMPTS: {} };
new Function("window", readFileSync(new URL("../../prompts/work.js", import.meta.url), "utf8"))(win);

test("sideEffectOf：看后台是读，结束它才是动手；run_command 照旧", () => {
  const f = load(["sideEffectOf", "TOOLS"]);
  const check = f.TOOLS.get("check_command");
  assert.equal(f.sideEffectOf(check, { id: "bg1" }), false);
  assert.equal(f.sideEffectOf(check, { id: "bg1", stop: true }), true);
  assert.equal(f.sideEffectOf(f.TOOLS.get("run_command"), { command: "ls" }), true);
  // 函数式的副作用不自动带 digest；这一件显式写了：只看时给空串（下一问不留这一行），真结束、取消时给一行
  assert.equal(typeof check.digest, "function");
  assert.equal(check.digest({ name: "check_command", effect: false, title: "bg1", result: "进行中" }), "");
  assert.match(check.digest({ name: "check_command", effect: true, title: "bg1 · 结束", result: "已结束 · 退出码 0" }), /bg1 · 结束/);
});

test("守写了 on: check_command：结束后台过不了禁令，普通查看照旧放行", async () => {
  const f = load([
    "keepHook",
    "TOOLS",
    `setup: prompts => {
      Object.assign(PROMPTS, prompts);
      intents.set("c1", {
        intent: {
          nodes: {
            训练: { id: "训练", claim: "不经批准不结束训练", check: "批准过", keep: true, on: "check_command", anchors: [] }
          }
        },
        closed: new Set()
      });
      commandPolicyOf = () => "auto";
    }`
  ]);
  f.setup(win.YAN_PROMPTS);
  const ctx = { conversation: { id: "c1", messages: [] } };
  assert.equal(await f.keepHook({ name: "check_command" }, { id: "bg1" }, ctx), null, "查看不被拦");
  const blocked = await f.keepHook({ name: "check_command" }, { id: "bg1", stop: true }, ctx);
  assert.equal(blocked?.ok, false);
  assert.match(blocked.content, /不经批准不结束训练/);
});

test("取消定时同样算动手", async () => {
  const f = load(["sideEffectOf", "TOOLS"]);
  assert.equal(f.sideEffectOf(f.TOOLS.get("check_command"), { id: "t1", stop: true }), true);
});

test("后台尚未结束的查看：保留新输出和等待参数，提醒只等结果时交回给完成回报", async () => {
  const f = load([
    "TOOLS",
    `setup: (prompts, call) => {
      Object.assign(PROMPTS, prompts);
      bridge = call;
    }`
  ]);
  const calls = [];
  f.setup(win.YAN_PROMPTS, async (path, body) => {
    calls.push({ path, body });
    return { id: "bg1", running: true, stdout: "新的一行", stderr: "" };
  });
  const step = { name: "check_command" },
    conversation = { messages: [{ steps: [{ bg: { id: "bg1", key: "key" } }] }] },
    ctx = { conversation, signal: new AbortController().signal },
    result = await f.TOOLS.get("check_command").run(step, { id: "bg1", wait: 60 }, ctx);
  assert.deepEqual(calls, [{ path: "/api/work/check", body: { id: "bg1", stop: false, wait: 60, key: "key" } }]);
  assert.equal(result.display, "进行中");
  assert.match(result.content, /只等最终结果.*完成后会向发起者送回回报/);
  assert.match(result.content, /新的一行/);
  const stopped = await f.TOOLS.get("check_command").run(step, { id: "bg1", stop: true }, ctx);
  assert.doesNotMatch(stopped.content, /完成后会向发起者送回回报/);
});
