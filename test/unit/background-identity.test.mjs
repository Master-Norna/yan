// 后台指令的编号在桥接重启后会重数（见 server/work/shell.js 的 checkBackground）：check_command 要带上开它时
// 记下的 key，不能只凭编号认身份——旧对话里的 bg1 与重启后的另一条 bg1 是两回事
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("check_command 带上开它时记下的 key：桥接按 key 认身份，同编号的另一条不会被停掉", async () => {
  const f = load([
    "TOOLS",
    "store",
    "install: post => { bridge = post; saveStoreSoon = () => {}; refreshSteps = () => {}; renderClepsydra = () => {}; }"
  ]);
  const sent = [];
  f.install((route, payload) => {
    sent.push({ route, ...payload });
    // 桥接那头：编号在，但那是重启后另一条同号的指令，key 对不上——旧的那条已随重启结束，不能动这一条
    if (payload.key && payload.key !== "new-boot-key") throw Error("没有编号为 bg1 的后台指令（桥接重启过的话，之前的后台指令已随之结束）");
    return { id: "bg1", running: false, exitCode: 0, stdout: "", stderr: "", durationMs: 1 };
  });
  const step = { id: "old-step", name: "run_command", bg: { id: "bg1", key: "old-boot-key", state: "done" } };
  const answer = { id: "old-answer", steps: [step] };
  const conversation = { id: "old-conversation", messages: [answer] };
  f.store.conversations = [conversation];
  await assert.rejects(
    f.TOOLS.get("check_command").run(
      { id: "check-step" },
      { id: "bg1", stop: true },
      { conversation, assistant: answer, signal: new AbortController().signal }
    ),
    /没有编号为 bg1 的后台指令/
  );
  assert.deepEqual(sent, [{ route: "/api/work/check", id: "bg1", stop: true, wait: 0, key: "old-boot-key" }]);
});

test("对话里没有这一条步骤时，不向桥接发送请求", async () => {
  const f = load([
    "TOOLS",
    "store",
    "install: post => { bridge = post; saveStoreSoon = () => {}; refreshSteps = () => {}; renderClepsydra = () => {}; }"
  ]);
  const sent = [];
  f.install((route, payload) => {
    sent.push({ route, ...payload });
    return { id: "bg9", running: true, exitCode: null, stdout: "", stderr: "", durationMs: 1 };
  });
  const answer = { id: "answer", steps: [] };
  const conversation = { id: "conversation", messages: [answer] };
  f.store.conversations = [conversation];
  for (const stop of [false, true])
    await assert.rejects(
      f.TOOLS.get("check_command").run(
        { id: "check-step" },
        { id: "bg9", wait: 2, stop },
        { conversation, assistant: answer, signal: new AbortController().signal }
      ),
      /当前对话没有编号为 bg9/
    );
  assert.deepEqual(sent, []);
  answer.steps.push({ id: "legacy", name: "run_command", bg: { id: "bg9", state: "running" } });
  await assert.rejects(
    f.TOOLS.get("check_command").run(
      { id: "check-step" },
      { id: "bg9", stop: true },
      { conversation, assistant: answer, signal: new AbortController().signal }
    ),
    /缺少身份凭据/
  );
  assert.deepEqual(sent, []);
});

test("帮手开的后台：步骤在 sub.steps 里，也照旧带上开它时的 key", async () => {
  const f = load([
    "TOOLS",
    "store",
    "install: post => { bridge = post; saveStoreSoon = () => {}; refreshSteps = () => {}; renderClepsydra = () => {}; }"
  ]);
  const sent = [];
  f.install((route, payload) => {
    sent.push({ route, ...payload });
    if (payload.key && payload.key !== "new-boot-key") throw Error("没有编号为 bg1 的后台指令");
    return { id: "bg1", running: false, exitCode: 0, stdout: "", stderr: "", durationMs: 1 };
  });
  // 帮手自己挂的后台指令存在差遣那一步的 sub.steps 下（见 90-delegate.js）
  const step = { id: "helper-bg", name: "run_command", bg: { id: "bg1", key: "OLD-BOOT-1", state: "running" } };
  const answer = { id: "old-answer", steps: [{ id: "delegate-step", name: "delegate", sub: { steps: [step] } }] };
  const conversation = { id: "old-conversation", messages: [answer] };
  f.store.conversations = [conversation];
  await assert.rejects(
    f.TOOLS.get("check_command").run(
      { id: "check-step" },
      { id: "bg1", stop: true },
      { conversation, assistant: answer, signal: new AbortController().signal }
    ),
    /没有编号为 bg1 的后台指令/
  );
  assert.deepEqual(sent, [{ route: "/api/work/check", id: "bg1", stop: true, wait: 0, key: "OLD-BOOT-1" }]);
});

test("停止请求没送到（网络断了）：不撤完成监听，后台结束仍会叫醒", async () => {
  const f = load([
    "TOOLS",
    "store",
    "bgWatches",
    `install: () => {
      bridge = async () => { throw Error("网络断了"); };
      saveStoreSoon = () => {};
      refreshSteps = () => {};
      settleBackground = () => {};
    }`
  ]);
  const step = { id: "s1", name: "run_command", bg: { id: "bg1", key: "k", state: "running" } };
  const answer = { id: "a", steps: [step] };
  const conversation = { id: "c", messages: [answer] };
  f.store.conversations = [conversation];
  const controller = new AbortController();
  f.bgWatches.set("s1", controller);
  f.install();
  await assert.rejects(
    f.TOOLS.get("check_command").run(
      { id: "check-step" },
      { id: "bg1", stop: true },
      { conversation, assistant: answer, signal: new AbortController().signal }
    ),
    /网络断了/
  );
  assert.equal(f.bgWatches.get("s1"), controller, "监听还挂着");
  assert.equal(controller.signal.aborted, false);
});

test("停止请求成功：撤下监听，不再多叫醒一回", async () => {
  const f = load([
    "TOOLS",
    "store",
    "bgWatches",
    `install: () => {
      bridge = async () => ({ id: "bg1", running: false, exitCode: 0, stdout: "", stderr: "", durationMs: 1 });
      saveStoreSoon = () => {};
      refreshSteps = () => {};
      settleBackground = () => {};
    }`
  ]);
  const step = { id: "s1", name: "run_command", bg: { id: "bg1", key: "k", state: "running" } };
  const answer = { id: "a", steps: [step] };
  const conversation = { id: "c", messages: [answer] };
  f.store.conversations = [conversation];
  const controller = new AbortController();
  f.bgWatches.set("s1", controller);
  f.install();
  await f.TOOLS.get("check_command").run(
    { id: "check-step" },
    { id: "bg1", stop: true },
    { conversation, assistant: answer, signal: new AbortController().signal }
  );
  assert.equal(controller.signal.aborted, true);
});

// 报告 16：后台第一批就已结束（running:false, more:true），桥接那边还留着后续输出。
// 以前只给「还在跑」的步骤存身份，check_command 按编号找不到它，后续输出领不出来。
test("后台第一批就已结束、还有后续输出：留下编号与凭据，接着 check_command 领得到", async () => {
  const f = load([
    "TOOLS",
    "store",
    "bgWatches",
    `install: post => {
      bridge = post;
      saveStoreSoon = () => {};
      refreshSteps = () => {};
      renderClepsydra = () => {};
      settleBackground = () => {};
      askApproval = async () => true;
    }`
  ]);
  const sent = [];
  f.install(async (route, payload) => {
    sent.push({ route, ...payload });
    if (route === "/api/work/screen") return { ok: true };
    if (route === "/api/work/run")
      return { id: "bg1", key: "k1", running: false, more: true, exitCode: 0, stdout: "前一半", stderr: "", durationMs: 12 };
    return { id: "bg1", key: "k1", running: false, more: false, exitCode: 0, stdout: "后一半", stderr: "", durationMs: 12 };
  });
  const step = { id: "s1", name: "run_command", arguments: "{}" },
    answer = { id: "a", steps: [step] },
    conversation = { id: "c", messages: [answer], commandPolicy: "auto", workdir: "/demo" };
  f.store.conversations = [conversation];
  await f.TOOLS.get("run_command").run(
    step,
    { command: "echo hi", background: true },
    { conversation, assistant: answer, signal: new AbortController().signal }
  );
  assert.equal(step.bg?.id, "bg1");
  assert.equal(step.bg?.state, "done");
  assert.equal(step.bg?.key, "k1");
  assert.equal(f.bgWatches.size, 0, "已结束的不挂唤醒");

  const check = { id: "chk", name: "check_command", arguments: "{}" };
  const out = await f.TOOLS.get("check_command").run(
    check,
    { id: "bg1" },
    { conversation, assistant: answer, signal: new AbortController().signal }
  );
  assert.match(out.content, /后一半/);
  assert.equal(sent.at(-1).route, "/api/work/check");
  assert.equal(sent.at(-1).key, "k1");
});
