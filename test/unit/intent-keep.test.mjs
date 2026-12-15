import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./harness.mjs";

const TEST_KEY = "test:node check.js";
const win = { YAN_PROMPTS: {} };
new Function("window", readFileSync(new URL("../../prompts/work.js", import.meta.url), "utf8"))(win);

function runtime({ fileKeep = false, version = "1" } = {}) {
  const f = load([
    "asIntent",
    "applyIntentOps",
    "intentState",
    "intentWatch",
    "intentRound",
    "intentGate",
    "intentSettleKeeps",
    "openIntentCard",
    "glanceIntent",
    "keepIntent",
    "intents",
    "glance: c => intentGlances.get(glanceKey(c))",
    "forgetGlance: c => intentGlances.delete(glanceKey(c))",
    `setup: (request, prompts) => {
      bridge = request; Object.assign(PROMPTS, prompts);
      workScope = c => ({ workdir: c.workdir }); commandPolicyOf = () => 'auto';
      currentConversation = () => null; refreshSteps = saveStoreSoon = showInFileViewer = paintIntentCard = () => {};
    }`
  ]);
  const conversation = { id: "c1", workdir: "E:/isolated" },
    intent = f.applyIntentOps(
      f.asIntent(null),
      [
        { id: "上线", claim: "能部署", check: "可访问", root: true, anchors: ["file:a.txt"], state: "done" },
        { id: "测过", claim: "测试要过", check: "退出码 0", keep: true, anchors: [TEST_KEY], state: "done" },
        ...(fileKeep ? [{ id: "资料", claim: "保留说明", check: "可读", keep: true, anchors: ["file:a.txt"], state: "done" }] : [])
      ],
      { prints: { "file:a.txt": "original", [TEST_KEY]: "过" }, ask: "收尾前测试要过" }
    ),
    commands = [];
  let filePrint = "original",
    exitCode = 0,
    pending = null,
    disk = { data: intent, version };
  f.setup(async (url, body) => {
    if (url === "/api/work/intent") return disk;
    if (url === "/api/work/prints") return { prints: { "a.txt": filePrint } };
    assert.equal(url, "/api/work/run");
    commands.push(body.command);
    const result = pending;
    pending = null;
    return result || { exitCode };
  }, win.YAN_PROMPTS);
  f.keepIntent(conversation, intent, { "file:a.txt": filePrint, [TEST_KEY]: "过" }, version);
  return {
    ...f,
    conversation,
    intent,
    commands,
    setDisk: (data, version) => (disk = { data, version }),
    change: (print, code) => {
      filePrint = print;
      exitCode = code;
    },
    defer: () => {
      let resolve;
      pending = new Promise(done => {
        resolve = done;
      });
      return resolve;
    }
  };
}

for (const reason of ["文件凭据变化", "改过图"])
  test(`收尾前${reason}且守的测试失败：记清事由，修好后刷新，测试每阶段只跑一次`, async () => {
    const f = runtime(),
      c = f.conversation,
      watch = f.intentWatch(c),
      assistant = { content: "已完成", steps: [{ id: "w1", name: "write_file", status: "done", change: { path: "a.txt" } }] };
    f.change(reason === "文件凭据变化" ? "changed" : "original", 1);
    if (reason === "文件凭据变化") await f.intentRound(c, watch);
    else assistant.steps.push({ id: "i1", name: "update_intent", status: "done" });
    const gate = await f.intentGate(c, assistant, watch),
      step = assistant.steps.at(-1);
    assert.equal(step.result, "测过 · 测试不过");
    assert.equal(step.keep, true);
    assert.equal(watch.kept, true);
    assert.equal(watch.bounces.get("测过"), 1);
    assert.match(gate.content, /测过 1 回/);
    assert.deepEqual(f.commands, ["node check.js"]);
    await f.intentRound(c, watch);
    assert.equal(watch.bounces.get("测过"), 1, "后续工具轮不把同一次测试失败重复算作回归");
    f.change("original", 0);
    if (watch.kept) await f.intentSettleKeeps(c);
    const shown = f.glance(c);
    assert.equal(f.intentState(shown.intent, "测过", shown.now), "done");
    assert.deepEqual(f.commands, ["node check.js", "node check.js"]);
    assert.equal(await f.intentGate(c, assistant, watch), null, "只拦一次");
  });

test("收尾复查时守的测试由不过转为过：不拦，题下与书眉也当即刷新", async () => {
  const f = runtime(),
    c = f.conversation,
    // 开工时凭据里这一项是「不过」：题下与书眉此刻挂着待复核
    stale = { "file:a.txt": "original", [TEST_KEY]: "不过" };
  f.keepIntent(c, f.intent, stale);
  const watch = f.intentWatch(c),
    assistant = { content: "已完成", steps: [{ id: "w1", name: "write_file", status: "done", change: { path: "a.txt" } }] };
  assert.equal(f.intentState(f.glance(c).intent, "测过", f.glance(c).now), "stale");
  // 这一答把测试修好了：收尾复查拿到「过」，没有新转待复核的，不拦这一答
  f.change("original", 0);
  assert.equal(await f.intentGate(c, assistant, watch), null);
  assert.deepEqual(f.commands, ["node check.js"], "测试只跑这一回，不为刷新显示再跑一次");
  assert.equal(f.intentState(f.glance(c).intent, "测过", f.glance(c).now), "done");
});

test("守的测试仍过、图也没变：只查一次，照常收尾", async () => {
  const f = runtime(),
    c = f.conversation,
    watch = f.intentWatch(c);
  assert.equal(await f.intentGate(c, { steps: [{ name: "write_file", status: "done" }] }, watch), null);
  assert.equal(watch.kept, false);
  assert.deepEqual(f.commands, ["node check.js"]);
});

test("收尾复查期间图被同版本重读：测试转绿仍更新题下与书眉", async () => {
  const f = runtime(),
    c = f.conversation,
    stale = { "file:a.txt": "original", [TEST_KEY]: "不过" };
  f.keepIntent(c, f.intent, stale, "1");
  const watch = f.intentWatch(c),
    assistant = { content: "已完成", steps: [{ id: "w1", name: "write_file", status: "done", change: { path: "a.txt" } }] };
  assert.equal(f.intentState(f.glance(c).intent, "测过", f.glance(c).now), "stale");
  f.change("original", 0);
  const resolve = f.defer(),
    gating = f.intentGate(c, assistant, watch);
  for (let i = 0; i < 50 && !f.commands.length; i++) await new Promise(done => setTimeout(done, 0));
  // 同版本、内容相同的图被重读：intents 里换了一份新对象，书眉仍挂着开工时那份
  const held = f.intents.get(c.id);
  f.intents.set(c.id, { intent: f.asIntent(f.intent), now: held.now, closed: held.closed, version: held.version });
  resolve({ exitCode: 0 });
  assert.equal(await gating, null);
  assert.equal(f.intentState(f.glance(c).intent, "测过", f.glance(c).now), "done", "同版本重读不该挡住这一回的刷新");
});

for (const change of ["同一对话换新图", "同目录另一对话换新图", "对话改绑目录"])
  test(`收尾复查尚未返回时${change}：迟到结果不改回旧显示`, async () => {
    const f = runtime(),
      c = f.conversation,
      before = f.glance(c),
      resolve = await f.defer();
    const settling = f.intentSettleKeeps(c);
    if (change === "对话改绑目录") c.workdir = "E:/another";
    else {
      const next = structuredClone(f.intent);
      next.nodes["上线"].claim = "新的交付目标";
      f.keepIntent(change === "同一对话换新图" ? c : { ...c, id: "c2" }, next, { [TEST_KEY]: "不过" }, "2");
    }
    const shown = f.glance(c);
    resolve({ exitCode: 0 });
    await settling;
    assert.equal(f.glance(c), shown);
    if (change === "对话改绑目录") assert.equal(f.glance({ ...c, workdir: "E:/isolated" }), before);
    else assert.equal(f.glance(c).intent.nodes["上线"].claim, "新的交付目标");
  });

test("书眉首次现读：记图文件版本，只取文件指纹，不重跑测试", async () => {
  const f = runtime({ fileKeep: true }),
    c = f.conversation;
  f.forgetGlance(c);
  await f.glanceIntent(c);
  assert.equal(f.glance(c).version, "1");
  assert.deepEqual(f.glance(c).now, { "file:a.txt": "original" });
  assert.deepEqual(f.commands, []);
});

// 只让虚构的测试退出码迟到；不执行指令，也不走动手前的钩子。
for (const [phase, refresh] of [
  ["收尾复查", (f, c) => f.intentGate(c, { steps: [{ name: "write_file", status: "done" }] }, f.intentWatch(c))],
  ["收工补查", (f, c) => f.intentSettleKeeps(c)]
]) {
  test(`${phase}：打开图卡同版本重读，迟到的测试转绿不盖掉新文件指纹`, async () => {
    const f = runtime({ fileKeep: true }),
      c = f.conversation;
    f.keepIntent(c, f.intent, { "file:a.txt": "original", [TEST_KEY]: "不过" }, "1");
    const resolve = f.defer(),
      refreshing = refresh(f, c);
    assert.deepEqual(f.commands, ["node check.js"]);
    const held = f.intents.get(c.id),
      live = { ...held, intent: f.asIntent(f.intent) };
    f.intents.set(c.id, live);
    f.change("changed", 0);
    await f.openIntentCard(c);
    assert.notEqual(f.glance(c).intent, held.intent, "图卡确实重读了一份新对象");
    assert.equal(f.glance(c).now["file:a.txt"], "changed");
    resolve({ exitCode: 0 });
    await refreshing;
    assert.equal(f.intents.get(c.id), live);
    assert.equal(live.now[TEST_KEY], "过", "把结果写进当前对话记录，不写回起跑时的对象");
    assert.equal(held.now[TEST_KEY], "不过");
    assert.equal(f.glance(c).now[TEST_KEY], "过");
    assert.equal(f.glance(c).now["file:a.txt"], "changed");
  });

  test(`${phase}：没有版本但还是原记录，测试转绿照常更新`, async () => {
    const f = runtime({ version: "" }),
      c = f.conversation;
    f.keepIntent(c, f.intent, { "file:a.txt": "original", [TEST_KEY]: "不过" });
    const held = f.intents.get(c.id);
    await refresh(f, c);
    assert.equal(f.intents.get(c.id), held);
    assert.equal(held.now[TEST_KEY], "过");
    assert.equal(f.glance(c).now[TEST_KEY], "过");
  });

  for (const change of ["无版本的记录被替换", "同一对话换新版本", "同版本已有较新的测试指纹", "同目录已有较新的测试指纹", "对话改绑目录"])
    test(`${phase}：${change}，迟到结果不覆盖当前记录`, async () => {
      const version = change === "无版本的记录被替换" ? "" : "1",
        f = runtime({ version }),
        c = f.conversation,
        stale = { "file:a.txt": "original", [TEST_KEY]: "不过" };
      f.keepIntent(c, f.intent, stale, version);
      const resolve = f.defer(),
        refreshing = refresh(f, c);
      assert.deepEqual(f.commands, ["node check.js"]);
      if (change === "对话改绑目录") c.workdir = "E:/another";
      else if (change === "同版本已有较新的测试指纹" || change === "同目录已有较新的测试指纹") {
        f.keepIntent(
          change === "同目录已有较新的测试指纹" ? { ...c, id: "c2" } : c,
          f.asIntent(f.intent),
          { ...stale, [TEST_KEY]: "过" },
          "1"
        );
      } else if (change === "同一对话换新版本") {
        f.keepIntent(c, f.asIntent(f.intent), stale, "2");
      } else f.intents.set(c.id, { ...f.intents.get(c.id), intent: f.asIntent(f.intent) });
      const live = f.intents.get(c.id),
        now = live.now,
        original = { ...c, workdir: "E:/isolated" },
        shown = f.glance(original);
      // 先前本就是「不过」，这里只观测状态不回滚，不引出新的收尾对照。
      resolve({ exitCode: change.includes("较新的测试指纹") ? 1 : 0 });
      await refreshing;
      assert.equal(f.intents.get(c.id), live);
      if (phase === "收尾复查" && change === "同目录已有较新的测试指纹") assert.deepEqual(live.now, now);
      else assert.equal(live.now, now);
      assert.equal(f.glance(original), shown);
      if (change === "对话改绑目录") assert.equal(f.glance(c), undefined);
    });
}

for (const when of ["动手前", "测试在途时"])
  test(`收尾复查：同目录另一对话${when}换新版图，仍记本答的测试失败，不覆盖书眉`, async () => {
    const f = runtime(),
      c = f.conversation,
      other = { ...c, id: "c2" },
      watch = f.intentWatch(c),
      answer = { content: "已完成", steps: [{ name: "write_file", status: "done" }] };
    const showNew = () => f.keepIntent(other, f.asIntent(f.intent), { [TEST_KEY]: "过" }, "2");
    if (when === "动手前") showNew();
    const resolve = f.defer(),
      gating = f.intentGate(c, answer, watch);
    assert.deepEqual(f.commands, ["node check.js"], "书眉摆的是别版，也得跑本答的测试");
    if (when === "测试在途时") showNew();
    const shown = f.glance(other);
    resolve({ exitCode: 1 });
    assert.ok(await gating, "测试失败仍走收尾对照");
    assert.equal(watch.bounces.get("测过"), 1);
    assert.equal(f.intents.get(c.id).now[TEST_KEY], "不过");
    assert.equal(f.glance(c), shown);
    assert.equal(shown.version, "2");
    assert.equal(shown.now[TEST_KEY], "过");
    assert.deepEqual(f.commands, ["node check.js"], "只跑一次本答同版本的测试");
  });

test("收尾对照重读到磁盘新版本：不把上一版的测试结果沿用过去", async () => {
  const f = runtime(),
    c = f.conversation,
    watch = f.intentWatch(c),
    answer = { content: "已完成", steps: [{ name: "write_file", status: "done" }] },
    resolve = f.defer(),
    gating = f.intentGate(c, answer, watch);
  assert.deepEqual(f.commands, ["node check.js"]);
  const next = f.asIntent(f.intent);
  next.nodes["上线"].claim = "另一版目标";
  f.setDisk(next, "2");
  f.keepIntent({ ...c, id: "c2" }, next, { [TEST_KEY]: "过" }, "2");
  const shown = f.glance(c);
  resolve({ exitCode: 1 });
  assert.ok(await gating);
  assert.equal(watch.bounces.get("测过"), 1, "上一版上观察到的回归仍记一笔");
  assert.deepEqual(f.commands, ["node check.js", "node check.js"], "新版本重新验证，使用新结果");
  assert.equal(f.intents.get(c.id).version, "2");
  assert.equal(f.intents.get(c.id).now[TEST_KEY], "过");
  assert.equal(f.glance(c), shown);
});

// 守的钩子：写了 on 的守，对得上的那一步动手前先跑它挂的测试；平时不取它的指纹，收尾时也不重查
function hookRuntime({
  policy = "auto",
  exitCode = 1,
  keep = {},
  grant = true,
  before = [],
  failure = false,
  flagged = false,
  readFailure = false
} = {}) {
  const f = load([
    "asIntent",
    "applyIntentOps",
    "normalizeIntentOps",
    "intentSealing",
    "intentSealedAnchors",
    "intentWatch",
    "intentGate",
    "keepIntent",
    "keepHook",
    `setup: (request, prompts, policy, ask, flagged) => {
      bridge = request; Object.assign(PROMPTS, prompts); askApproval = ask;
      workScope = c => ({ workdir: c.workdir, permission: policy }); commandPolicyOf = () => policy;
      reviewOn = () => flagged;
      currentConversation = () => null; refreshSteps = saveStoreSoon = () => {};
    }`
  ]);
  const conversation = { id: "c1", workdir: "E:/isolated" },
    { ops, problems } = f.normalizeIntentOps(f.asIntent(null), [
      { id: "上线", claim: "能部署", check: "可访问", root: true, needs: ["部署"] },
      { id: "部署", claim: "推上去", check: "看得到" },
      ...before,
      {
        id: "算力",
        claim: "只用获准的机器",
        check: "守卫脚本过",
        keep: true,
        on: "ssh|10\\.1\\.",
        anchors: ["test:python guard.py"],
        ...keep
      }
    ]),
    intent = f.applyIntentOps(f.asIntent(null), ops, { prints: {} }),
    runs = [],
    asked = [];
  let diskIntent = intent;
  f.setup(
    async (url, body) => {
      if (url === "/api/work/intent") {
        if (readFailure) throw Error("offline");
        return { data: diskIntent, version: "1" };
      }
      if (url === "/api/work/screen") return { why: "需审查" };
      assert.equal(url, "/api/work/run");
      runs.push(body);
      if (failure) throw Error("offline");
      return { exitCode, stdout: "预约已过截止", stderr: "" };
    },
    win.YAN_PROMPTS,
    policy,
    async step => {
      asked.push(step.gate);
      return grant;
    },
    flagged
  );
  f.keepIntent(conversation, intent, {});
  const ctx = { conversation, assistant: { steps: [] } };
  return { ...f, conversation, intent, problems, runs, asked, ctx, setDisk: next => (diskIntent = next) };
}

test("钩子：对得上的指令动手前跑守的测试，将要做的交给它；不过即不做", async () => {
  const f = hookRuntime();
  assert.deepEqual(f.problems, []);
  const outcome = await f.keepHook({ name: "run_command" }, { command: "ssh 10.1.2.3 train.sh" }, f.ctx);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.display, "守拦下 · 算力");
  assert.match(outcome.content, /守「算力」拦下了这一步，没有执行：测试「python guard\.py」不过（退出码 1）。\n预约已过截止/);
  assert.deepEqual(f.runs[0].hook, { tool: "run_command", target: "ssh 10.1.2.3 train.sh" });
  assert.equal(f.runs[0].command, "python guard.py");
});

test("钩子：对不上的、改图本身、测试过了的都放行", async () => {
  const f = hookRuntime();
  assert.equal(await f.keepHook({ name: "run_command" }, { command: "npm test" }, f.ctx), null);
  assert.equal(await f.keepHook({ name: "read_file" }, { path: "ssh.txt" }, f.ctx), null, "没有副作用的不过钩子");
  assert.equal(await f.keepHook({ name: "update_intent" }, { nodes: [{ id: "ssh", state: "removed" }] }, f.ctx), null);
  assert.equal(f.runs.length, 0);
  const pass = hookRuntime({ exitCode: 0 });
  assert.equal(await pass.keepHook({ name: "write_file" }, { path: "deploy/ssh_config" }, pass.ctx), null);
  assert.equal(pass.runs.length, 1);
});

test("钩子：问而后行不自动跑非只读测试，未验证即拦下", async () => {
  const f = hookRuntime({ policy: "ask" });
  const outcome = await f.keepHook({ name: "run_command" }, { command: "ssh 10.1.2.3" }, f.ctx);
  assert.equal(outcome.ok, false);
  assert.equal(f.runs.length, 0);
});

test("钩子：桥接失败或测试需审查都不能默许目标动作", async () => {
  for (const options of [{ failure: true }, { policy: "review", flagged: true }]) {
    const f = hookRuntime(options);
    const outcome = await f.keepHook({ name: "run_command" }, { command: "ssh 10.1.2.3" }, f.ctx);
    assert.equal(outcome.ok, false);
    assert.match(outcome.content, /未能验证/);
    assert.equal(f.runs.length, options.flagged ? 0 : 1);
  }
});

test("钩子挂的测试平时不取指纹，动过手的那一答收尾也不重查", async () => {
  const f = hookRuntime(),
    ops = [{ id: "算力", state: "done" }];
  assert.deepEqual(f.intentSealing(f.intent, ops), []);
  assert.deepEqual(f.intentSealedAnchors(f.intent), []);
  assert.deepEqual(f.intent.nodes["算力"].seal.prints, {});
  const assistant = { content: "已完成", steps: [{ id: "r1", name: "run_command", status: "done" }] };
  assert.equal(await f.intentGate(f.conversation, assistant, f.intentWatch(f.conversation)), null);
  assert.equal(f.runs.length, 0);
});

test("撤了钩子的守转收尾重查：撤时补记测试的指纹", () => {
  const f = hookRuntime(),
    ops = [{ id: "算力", on: "" }];
  assert.deepEqual(f.intentSealing(f.intent, ops), ["test:python guard.py"]);
  const next = f.applyIntentOps(f.intent, ops, { prints: { "test:python guard.py": "过" } });
  assert.equal(next.nodes["算力"].on, undefined);
  assert.deepEqual(next.nodes["算力"].seal.prints, { "test:python guard.py": "过" });
  assert.deepEqual(f.intentSealedAnchors(next), ["test:python guard.py"]);
});

test("没挂测试的钩子即禁令：对上就不做，不请示", async () => {
  const f = hookRuntime({ keep: { anchors: [] } }),
    out = await f.keepHook({ name: "run_command" }, { command: "ssh gpu-9" }, f.ctx);
  assert.deepEqual(f.problems, []);
  assert.equal(out.display, "守拦下 · 算力");
  assert.match(out.content, /守「算力」拦下了这一步，没有执行：只用获准的机器/);
  assert.equal(f.runs.length + f.asked.length, 0);
  assert.equal(await f.keepHook({ name: "run_command" }, { command: "ls" }, f.ctx), null);
});

test("标了 ask 的钩子是关口：测试过了再请用户批，准了放行且这一步不再另问，跳过即不做", async () => {
  const granted = hookRuntime({ exitCode: 0, keep: { ask: true } }),
    step = { name: "run_command" };
  assert.equal(await granted.keepHook(step, { command: "ssh gpu-9" }, granted.ctx), null);
  assert.equal(granted.runs.length, 1);
  assert.deepEqual(granted.asked, [{ id: "算力", claim: "只用获准的机器", target: "ssh gpu-9" }]);
  assert.deepEqual(step.granted, ["算力"]);
  assert.equal(step.gate, undefined);
  const failing = hookRuntime({ keep: { ask: true } });
  assert.equal((await failing.keepHook({ name: "run_command" }, { command: "ssh gpu-9" }, failing.ctx)).display, "守拦下 · 算力");
  assert.equal(failing.asked.length, 0);
  const declined = hookRuntime({ keep: { ask: true, anchors: [] }, grant: false }),
    skipped = { name: "run_command" },
    out = await declined.keepHook(skipped, { command: "ssh gpu-9" }, declined.ctx);
  assert.equal(out.display, "守未准 · 算力");
  assert.equal(skipped.skipped, true);
  assert.equal(declined.runs.length, 0);
});

test("同一步对上关口与测试两条守：测试不过就不请批，过了才批一回", async () => {
  const gate = { id: "发布", claim: "放行前不外发", check: "用户批过", keep: true, on: "ssh", ask: true, anchors: [] },
    failing = hookRuntime({ before: [gate] });
  assert.deepEqual(failing.problems, []);
  assert.equal((await failing.keepHook({ name: "run_command" }, { command: "ssh gpu-9" }, failing.ctx)).display, "守拦下 · 算力");
  assert.equal(failing.asked.length, 0, "批了又被测试拦下，那回准许白费");
  const passing = hookRuntime({ exitCode: 0, before: [gate] }),
    step = { name: "run_command" };
  assert.equal(await passing.keepHook(step, { command: "ssh gpu-9" }, passing.ctx), null);
  assert.deepEqual(
    passing.asked.map(gate => gate.id),
    ["发布"]
  );
  assert.deepEqual(step.granted, ["发布"]);
});

test("on 的写法：只给守、须是合法的正则；ask 要有 on，撤了 on 关口随之撤", () => {
  const f = load(["asIntent", "normalizeIntentOps"]),
    problems = ops => f.normalizeIntentOps(f.asIntent(null), ops).problems.join("\n"),
    goal = { id: "上线", claim: "能部署", check: "可访问", root: true };
  assert.match(problems([goal, { id: "部署", claim: "推上去", check: "看得到", on: "ssh", root: true }]), /部署 不是守：on 只给守/);
  assert.doesNotMatch(problems([goal, { id: "算力", claim: "限机器", check: "看", keep: true, on: "ssh" }]), /算力/);
  assert.match(problems([goal, { id: "算力", claim: "限机器", check: "看", keep: true, ask: true }]), /算力 没写 on/);
  const g = load(["asIntent", "normalizeIntentOps", "applyIntentOps"]),
    gated = g.normalizeIntentOps(g.asIntent(null), [
      goal,
      { id: "发布", claim: "发前给我审", check: "批过", keep: true, on: "push", ask: true }
    ]),
    intent = g.applyIntentOps(g.asIntent(null), gated.ops);
  assert.doesNotMatch(gated.problems.join("\n"), /发布/);
  assert.equal(intent.nodes["发布"].ask, true);
  assert.equal(g.applyIntentOps(intent, [{ id: "发布", on: "" }]).nodes["发布"].ask, undefined);
  assert.match(
    problems([goal, { id: "算力", claim: "限机器", check: "看", keep: true, on: "ssh(", anchors: ["test:x"] }]),
    /算力 的 on 不是合法的正则/
  );
});

test("另一答改了守：下一次动手按磁盘最新约束，不必等主答收尾", async () => {
  const f = hookRuntime({ exitCode: 0 });
  const step = { name: "run_command" };
  assert.equal(await f.keepHook(step, { command: "git push" }, f.ctx), null);
  const next = structuredClone(f.intent);
  next.nodes["算力"].on = "git push";
  next.nodes["算力"].anchors = [];
  f.setDisk(next);
  assert.equal((await f.keepHook(step, { command: "git push" }, f.ctx)).display, "守拦下 · 算力");
  f.setDisk(f.intent);
  assert.equal(await f.keepHook(step, { command: "git push" }, f.ctx), null);
});

test("钩子：目录最新守读取失败时不用旧图放行，改图和只读仍不拦", async () => {
  const f = hookRuntime({ exitCode: 0, readFailure: true });
  const step = { name: "run_command" };
  const outcome = await f.keepHook(step, { command: "npm test" }, f.ctx);
  assert.equal(outcome.display, "守拦下", "旧行迹摘要仍可识别");
  assert.equal(step.errorDetail, "未能读取工作目录的图：offline");
  assert.equal(outcome.ok, false);
  assert.match(outcome.content, /未能读取目录最新的守/);
  assert.equal(f.runs.length, 0);
  assert.equal(await f.keepHook({ name: "read_file" }, { path: "ssh.txt" }, f.ctx), null);
  assert.equal(await f.keepHook({ name: "update_intent" }, {}, f.ctx), null);
});
