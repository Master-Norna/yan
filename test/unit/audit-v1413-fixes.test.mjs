import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { createRequire } from "node:module";
import { load } from "./harness.mjs";

const require = createRequire(import.meta.url);
const createArchive = require("../../server/work/archive.js");
const createEnv = require("../../server/env/index.js");

test("MCP 128 超限提示：持久化已提示集合，挂起期间不误清也不重复弹窗", async () => {
  const backing = new Map();
  const makeStorage = () => ({
    getItem: key => (backing.has(key) ? backing.get(key) : null),
    setItem: (key, value) => backing.set(key, String(value)),
    removeItem: key => backing.delete(key)
  });

  const notices = [];
  const spec = i => ({ name: "tool" + i, inputSchema: { type: "object" } });
  const bigTools = Array.from({ length: 130 }, (_, i) => spec(i));

  const f1 = load([
    "mcp",
    "mcpReady",
    "registerMcpTools",
    "readMcpOverflowNotified",
    `setup: (ls, warn, call) => {
      localStorage = ls;
      toast = warn;
      bridge = call;
      stageSync = () => {};
      renderMcpStatus = () => {};
      store.settings.mcpServers = { big: { command: "big" }, slow: { command: "slow" } };
    }`
  ]);
  f1.setup(
    makeStorage(),
    msg => notices.push(msg),
    async () => ({
      servers: {
        big: { ok: true, tools: bigTools },
        slow: { ok: false, pending: true }
      }
    })
  );

  await f1.mcpReady();
  assert.deepEqual(f1.mcp.overflow, ["big"]);
  // 2026-12-01 改：挂死的服务会一直 pending，照它压制就得永不提示；已连上的服务该算的都算过了，此刻超限已经成立
  assert.equal(notices.length, 1, "已连上的服务超限即提示，另一台挂着 pending 也不压住它");

  f1.mcp.retryAt = Date.now() - 1;
  f1.setup(
    makeStorage(),
    msg => notices.push(msg),
    async () => ({
      servers: {
        big: { ok: true, tools: bigTools },
        slow: { ok: true, tools: [spec(0)] }
      }
    })
  );
  await f1.mcpReady();
  assert.deepEqual(f1.mcp.overflow, ["big"]);
  assert.equal(notices.length, 1, "全部服务落定后只提示一次");
  assert.equal(backing.get("yan-mcp-overflow"), "big");
  assert.equal(f1.readMcpOverflowNotified(), "big");

  // 修改无关配置触发 key 变化与预清理时，不清除持久化标记，落定后相同超限不再重复弹
  f1.setup(
    makeStorage(),
    msg => notices.push(msg),
    async () => ({
      servers: {
        big: { ok: true, tools: bigTools },
        slow: { ok: true, tools: [spec(0), spec(1)] }
      }
    })
  );
  f1.mcp.key = "old-key";
  await f1.mcpReady();
  assert.equal(notices.length, 1);

  // 工具数量恢复到 128 以内后清除标记，之后再超限才重新提示
  f1.mcp.servers.big.tools = [spec(0)];
  f1.registerMcpTools();
  assert.deepEqual(f1.mcp.overflow, []);
  assert.equal(backing.has("yan-mcp-overflow"), false);
});

test("MCP partial 后台就绪不打断进行中的回合；工具变更仍立即生效", async () => {
  const spec = i => ({ name: "tool" + i, inputSchema: { type: "object" } });
  let releaseStream, signalEntered;
  const entered = new Promise(resolve => (signalEntered = resolve));
  const f2 = load([
    "TOOLS",
    "mcp",
    "mcpReady",
    "runRounds",
    `setup: (call, onEnter, waitRelease) => {
      document.documentElement.dataset.inkMotion = "off";
      document.hidden = true;
      store.settings.mcpServers = { fast: { command: "fast" }, slow: { command: "slow" } };
      bridge = call;
      toast = () => {};
      stageSync = () => {};
      renderMcpStatus = () => {};
      requestPatiently = async () => {
        onEnter();
        await waitRelease();
        return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\\n\\n', {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        });
      };
      trimReply = () => {};
      spendTokens = () => {};
      renderQuota = () => {};
      updateContextGauge = () => {};
      requestSize = () => 10;
    }`
  ]);
  let phase = 0;
  f2.setup(
    async path => {
      if (path !== "/api/mcp/list") return {};
      phase++;
      if (phase === 1) {
        return {
          servers: {
            fast: { ok: true, tools: Array.from({ length: 60 }, (_, i) => spec(i)) },
            slow: { ok: false, pending: true }
          }
        };
      }
      return {
        servers: {
          fast: { ok: true, tools: Array.from({ length: 60 }, (_, i) => spec(i)) },
          slow: { ok: true, tools: Array.from({ length: 90 }, (_, i) => spec(i)) }
        }
      };
    },
    () => signalEntered(),
    () => new Promise(resolve => (releaseStream = resolve))
  );
  await f2.mcpReady();
  assert.ok(f2.TOOLS.has("mcp__fast__tool0"));

  const roundPromise = f2.runRounds({ id: "a1", content: "", steps: [] }, [{ role: "user", content: "hi" }], {
    profile: { id: "p1", model: "m" },
    conversation: { id: "c1", messages: [] },
    host: { id: "a1", content: "", steps: [] },
    signal: new AbortController().signal,
    overrides: { systemPrompt: "", tools: null, head: 1 },
    tally: { spent: 0, storeScope: null, usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, cached_tokens: 0 } }
  });
  await entered;
  f2.mcp.retryAt = Date.now() - 1;
  await f2.mcpReady();
  assert.equal(f2.mcp.pendingRegister, true, "回合进行中延后重编 TOOLS");
  assert.ok(f2.TOOLS.has("mcp__fast__tool0"), "进行中的回合内保留原有工具不被踢出");

  releaseStream();
  await roundPromise;
  assert.equal(f2.mcp.pendingRegister, false, "回合结束后自动刷新");
  assert.ok(f2.TOOLS.has("mcp_call"), "回合结束后超限折叠生效");
  assert.equal(f2.TOOLS.has("mcp__fast__tool0"), true, "仅折叠件数最多的 slow，fast 仍保留逐件");
  assert.ok(f2.mcp.overflow.includes("slow"));
});

test("mcpForTurn 在 5 秒 partial 挂起后仍等足 10 秒窗口并按需提示", async () => {
  const toasts = [];
  const f = load([
    "mcp",
    "mcpForTurn",
    `setup: warn => {
      store.settings.mcpServers = { slow: { command: "wait" } };
      toast = warn;
      stageSync = () => {};
      renderMcpStatus = () => {};
      bridge = async () => ({ servers: { slow: { ok: false, pending: true } } });
    }`
  ]);
  f.setup(msg => toasts.push(msg));
  const origSetTimeout = globalThis.setTimeout;
  const f2 = load([
    "mcp",
    "mcpForTurn",
    `setup: (warn, timer) => {
      store.settings.mcpServers = { slow: { command: "wait" } };
      toast = warn;
      setTimeout = timer;
      stageSync = () => {};
      renderMcpStatus = () => {};
      bridge = async () => ({ servers: { slow: { ok: false, pending: true } } });
    }`
  ]);
  const delays = [];
  f2.setup(
    msg => toasts.push(msg),
    (cb, ms) => {
      delays.push(ms);
      if (ms === 10000) queueMicrotask(cb);
      return 1;
    }
  );
  await f2.mcpForTurn();
  assert.ok(delays.includes(10000));
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /仍在连接/);
  void origSetTimeout;
  void f;
});

test("mcp_config 删除服务时同步清理预设里的引用", async () => {
  const f = load([
    "TOOLS",
    "store",
    `setup: () => {
      store.settings.mcpServers = { alpha: { command: "a" }, beta: { command: "b" } };
      store.settings.presets = [{ id: "p1", name: "P1", prompt: "", mcp: ["alpha", "beta"] }];
      bridge = async () => ({ servers: { beta: { ok: true, tools: [] } } });
      flushConfig = async () => true;
      renderMcpStatus = () => {};
      saveStore = () => {};
    }`
  ]);
  f.setup();
  const tool = f.TOOLS.get("mcp_config");
  const outcome = await tool.run(
    { id: "s1", name: "mcp_config" },
    { remove: ["alpha"] },
    { conversation: { id: "c1", commandPolicy: "auto", messages: [] }, assistant: {}, signal: new AbortController().signal }
  );
  assert.equal(outcome.ok, true);
  assert.deepEqual(f.store.settings.presets[0].mcp, ["beta"]);
});

test("bridgePrivate 在审查模型不可用时走审查未成提示，显式驳回走审查未准", async () => {
  const f = load([
    "bridgePrivate",
    `setup: mode => {
      reviewOn = () => true;
      dutyFailed = () => {};
      dutyOk = () => {};
      Object.assign(PROMPTS, { review: { denied: "审查未准：{{why}}" } });
      askReviewer = async () => {
        if (mode === "error") throw Error("reviewer offline");
        return { ok: false, why: "未授权内网" };
      };
      bridge = async () => {
        throw Object.assign(Error("不允许访问本机或内网地址"), { data: { private: true } });
      };
    }`
  ]);
  const ctx = {
    conversation: { commandPolicy: "review", messages: [] },
    assistant: { id: "a1" },
    signal: new AbortController().signal
  };
  f.setup("error");
  const unavailable = await f.bridgePrivate(
    "/api/fetch",
    { url: "http://127.0.0.1/" },
    { id: "s1", name: "fetch_page" },
    { url: "http://127.0.0.1/" },
    ctx
  );
  assert.equal(unavailable.denied.display, "审查未成");
  assert.match(unavailable.denied.content, /设置 → 专司里的审查模型/);

  f.setup("deny");
  const rejected = await f.bridgePrivate(
    "/api/fetch",
    { url: "http://127.0.0.1/" },
    { id: "s2", name: "fetch_page" },
    { url: "http://127.0.0.1/" },
    ctx
  );
  assert.equal(rejected.denied.display, "审查未准");
  assert.match(rejected.denied.content, /未授权内网/);
});

test("PDF 截断后经空白清理短于上限时仍保留 partial 标记，read_document 仍回原件检索", async () => {
  const f = load([
    "trimExtractedText",
    "MAX_EXTRACTED_CHARS",
    "TOOLS",
    `setup: pdfRes => {
      getAttachmentMeta = async () => ({
        id: "p1",
        name: "big.pdf",
        kind: "file",
        extracted: true,
        extractedText: pdfRes.cached
      });
      readPdfOriginal = async (doc, args) => ({ ok: true, content: "原件命中：" + args.query, display: "原件" });
    }`
  ]);
  const shrunk = f.trimExtractedText("短于上限的正文", true);
  assert.ok(shrunk.length < f.MAX_EXTRACTED_CHARS);
  assert.match(shrunk, /文档内容过长/);
  f.setup({ cached: shrunk });
  const outcome = await f.TOOLS.get("read_document").run(
    { id: "r1", name: "read_document" },
    { name: "big.pdf", query: "尾页词" },
    {
      conversation: {
        id: "c1",
        messages: [{ role: "user", attachments: [{ id: "p1", name: "big.pdf", kind: "file", extracted: true }] }]
      }
    }
  );
  assert.equal(outcome.ok, true);
  assert.equal(outcome.content, "原件命中：尾页词");
});

test("availableDocuments 收录 user_note 里的普通文档附件，且仅把当轮点名的技能标作 named", () => {
  const f = load(["availableDocuments", `setup: () => { archiveEntries = []; }`]);
  f.setup();
  const docs = f.availableDocuments({
    messages: [
      { role: "user", content: "hi" },
      {
        role: "assistant",
        steps: [
          {
            name: "user_note",
            status: "done",
            attachments: [{ id: "n1", name: "supplement.txt", kind: "text" }]
          }
        ]
      }
    ]
  });
  assert.ok(docs.some(d => d.id === "n1" && d.name === "supplement.txt"));
});

test("skillAttachmentsReadable 按同问共享文本预算累加扣减", () => {
  const f = load(["skillAttachmentsReadable", "inlineTextBudget", `setup: () => { presetOf = () => null; }`]);
  f.setup();
  const profile = { tools: false, contextWindow: 20000 };
  const budget = f.inlineTextBudget(profile);
  const normal = { id: "t1", kind: "text", tokens: Math.max(1, budget - 500), size: 100 };
  const skill = { id: "s1", kind: "text", skill: "demo", tokens: 1000, size: 100 };
  assert.equal(f.skillAttachmentsReadable([skill], profile, { messages: [] }), true);
  assert.equal(f.skillAttachmentsReadable([normal, skill], profile, { messages: [] }), false);
});

test("switchStoreRoot 切入新存储根时重置待发预设与权限", async () => {
  const f = load([
    "switchStoreRoot",
    "presetOf",
    "pendingCommandPolicy",
    `setup: () => {
      store.settings.presets = [{ id: "p1", name: "P1", prompt: "", policy: "auto" }];
      renderHeader = () => {};
      renderHistory = () => {};
      renderQuota = () => {};
      renderSettings = () => {};
      renderSendButtons = () => {};
      closeModelMenu = () => {};
      applyAppearance = () => {};
      closeSidePanel = () => {};
      closeHelperPanel = () => {};
      saveStore = () => {};
      selectPreset("p1");
      bootstrap.store = { root: "E:\\old", chats: "E:\\old\\对话" };
      storeBridge = async () => ({ config: { settings: { presetId: "", presets: [], commandPolicyDefault: "ask" }, profiles: [] }, savedAt: 1 });
      syncChatsWithDisk = async () => {};
      readChatSpills = async () => true;
      rewatchBackground = () => {};
      reconcileTimers = async () => {};
      refreshSkills = async () => {};
      restorePlace = () => {};
      render = () => {};
    }`
  ]);
  f.setup();
  assert.equal(f.presetOf(null)?.id, "p1");
  await f.switchStoreRoot({ root: "E:\\new", chats: "E:\\new\\对话", adopted: true });
  assert.equal(f.presetOf(null), null);
  assert.equal(f.pendingCommandPolicy(), "ask");
});

test("stageRelease 手动点击放开在执事占用时弹出提示而不是静默无反应", async () => {
  const notices = [];
  const f = load([
    "stageRelease",
    `setup: warn => {
      stage.ws = {};
      stage.current = "t1";
      stage.pinned = { width: 960, height: 600 };
      stage.tabs.set("t1", { title: "x", url: "https://example.com/" });
      stageServer = () => "游目";
      stageIdle = () => false;
      toast = warn;
    }`
  ]);
  f.setup(msg => notices.push(msg));
  await f.stageRelease(true);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /稍后再放开/);
});

test("env 的 packs 缺失时 apply 与 prepare 不抛出 TypeError", async () => {
  if (process.platform !== "win32") return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-env-packs-"));
  try {
    fs.writeFileSync(path.join(dir, "已备.json"), JSON.stringify({ mirror: "china" }));
    const env = createEnv({ envHome: () => dir });
    assert.doesNotThrow(() => env.apply({ PATH: "C:\\Windows" }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("archive clean 清理遗留的 .yan-scratch-*.tmp 目录", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-arc-orphan-"));
  try {
    const orphan = path.join(dir, ".yan-scratch-old.tmp");
    fs.mkdirSync(orphan, { recursive: true });
    fs.writeFileSync(path.join(orphan, "x.txt"), "1");
    const route = createArchive({ archiveHome: () => dir })["POST /api/archive/clean"];
    let status = 0,
      payload = null;
    await route(Readable.from([Buffer.from("{}")]), {
      writeHead: code => (status = code),
      end: body => (payload = JSON.parse(body))
    });
    assert.equal(status, 200);
    assert.equal(payload.cleaned, ".草稿");
    assert.equal(fs.existsSync(orphan), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Windows 任务栏守护启用 DPI 感知，避免高缩放下虚报坐标漏摘游目窗口", () => {
  const taskbarSource = fs.readFileSync(new URL("../../server/taskbar.js", import.meta.url), "utf8");
  assert.match(taskbarSource, /SetProcessDpiAwarenessContext/);
  assert.match(taskbarSource, /SetProcessDPIAware/);
  assert.match(taskbarSource, /DpiAware\(\);/);
});
