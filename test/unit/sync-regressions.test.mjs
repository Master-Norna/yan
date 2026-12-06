import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("对话并发编辑：标题、置顶和同一消息的不同字段都保留", () => {
  const { mergeConversation } = load(["mergeConversation"]);
  const base = {
    id: "one",
    title: "原题",
    pinned: false,
    unread: false,
    updatedAt: "2026-01-01T00:00:00.000Z",
    messages: [{ id: "m1", content: "原文", note: "旧注" }],
    forks: [],
    threads: []
  };
  const ours = structuredClone(base);
  ours.title = "本机新题";
  ours.messages[0].content = "本机正文";
  const theirs = structuredClone(base);
  theirs.pinned = true;
  theirs.messages[0].note = "别处新注";
  const merged = mergeConversation(ours, theirs, base);
  assert.equal(merged.title, "本机新题");
  assert.equal(merged.pinned, true);
  assert.deepEqual(merged.messages, [{ id: "m1", content: "本机正文", note: "别处新注" }]);
});

test("旧版暂存没有共同起点时，目录字段优先且本机新增消息仍保留", () => {
  const { mergeConversation } = load(["mergeConversation"]);
  const ours = {
    id: "old",
    title: "本机旧题",
    unread: false,
    updatedAt: "2026-01-01T00:00:00.000Z",
    messages: [
      { id: "m1", content: "本机旧文" },
      { id: "m2", content: "本机新增" }
    ],
    forks: [],
    threads: []
  };
  const theirs = {
    ...ours,
    title: "目录新题",
    updatedAt: "2026-01-02T00:00:00.000Z",
    messages: [{ id: "m1", content: "目录新文" }]
  };
  const merged = mergeConversation(ours, theirs);
  assert.equal(merged.title, "目录新题");
  assert.deepEqual(
    merged.messages.map(item => item.content),
    ["目录新文", "本机新增"]
  );
});

test("作答中保留消息引用，也接收另一处独立修改的置顶", () => {
  const { mergeConversation, requestJobs } = load(["mergeConversation", "requestJobs"]);
  const base = {
    id: "busy",
    title: "原题",
    pinned: false,
    messages: [{ id: "m1", content: "正在写" }],
    forks: [],
    threads: []
  };
  const ours = structuredClone(base);
  const message = ours.messages[0];
  ours.title = "本机标题";
  const theirs = { ...structuredClone(base), pinned: true };
  requestJobs.set("busy", {});
  const merged = mergeConversation(ours, theirs, base);
  assert.equal(merged, ours);
  assert.equal(merged.messages[0], message);
  assert.equal(merged.title, "本机标题");
  assert.equal(merged.pinned, true);
});

test("MCP 配置变更后，旧请求的迟到响应不能覆盖新配置", async () => {
  const f = load([
    "mcp",
    "mcpReady",
    "setMcpEnv: (configs, call) => { store.settings.mcpServers = configs; bridge = call; renderMcpStatus = () => {}; }"
  ]);
  const waits = [];
  const call = () => new Promise(resolve => waits.push(resolve));
  f.setMcpEnv({ A: { command: "a" } }, call);
  const first = f.mcpReady();
  f.setMcpEnv({ B: { command: "b" } }, call);
  const second = f.mcpReady();
  waits[1]({ servers: { B: { ok: true, tools: [] } } });
  await second;
  waits[0]({ servers: { A: { ok: true, tools: [] } } });
  await first;
  assert.deepEqual(Object.keys(f.mcp.servers), ["B"]);
  assert.match(f.mcp.key, /"B"/);
});

test("MCP 服务全停用时，旧请求的迟到响应也不能恢复工具；空清单要报给桥接", async () => {
  const f = load([
    "mcp",
    "mcpReady",
    "setMcpEnv: (configs, call) => { store.settings.mcpServers = configs; bridge = call; renderMcpStatus = () => {}; }"
  ]);
  let finish;
  const sent = [];
  f.setMcpEnv({ A: { command: "a" } }, () => new Promise(resolve => (finish = resolve)));
  const first = f.mcpReady();
  f.setMcpEnv({}, (path, payload) => {
    sent.push({ path, servers: payload.servers });
    return Promise.resolve({ servers: {} });
  });
  await f.mcpReady();
  assert.deepEqual(
    sent,
    [{ path: "/api/mcp/list", servers: {} }],
    "停用最后一个服务也要报给桥接，旧会话才关得掉（见 server/mcp/index.js 的 drop）"
  );
  finish({ servers: { A: { ok: true, tools: [] } } });
  await first;
  assert.deepEqual(f.mcp.servers, {});
});

test("MCP 服务失败后到期重试，同一配置不永久缓存失败", async () => {
  const f = load([
    "mcp",
    "mcpReady",
    "setMcpEnv: (configs, call) => { store.settings.mcpServers = configs; bridge = call; renderMcpStatus = () => {}; }"
  ]);
  let calls = 0;
  f.setMcpEnv({ A: { command: "a" } }, async () => {
    calls++;
    return { servers: { A: { ok: calls > 1, tools: [] } } };
  });
  await f.mcpReady();
  assert.equal(f.mcp.servers.A.ok, false);
  await f.mcpReady();
  assert.equal(calls, 1);
  f.mcp.retryAt = Date.now() - 1;
  await f.mcpReady();
  assert.equal(calls, 2);
  assert.equal(f.mcp.servers.A.ok, true);
});

test("外部服务迟迟不响应时，发送消息只等短窗口，不向用户提示", async () => {
  const f = load([
    "mcpForTurn",
    "setMcpEnv: (configs, call) => { store.settings.mcpServers = configs; bridge = call; renderMcpStatus = () => {}; }",
    "setTimer: (timer, warn) => { setTimeout = timer; clearTimeout = () => {}; toast = warn; }"
  ]);
  let finish;
  const waits = [];
  f.setMcpEnv({ slow: { command: "wait" } }, () => new Promise(resolve => (finish = resolve)));
  f.setTimer(
    (callback, ms) => {
      waits.push(ms);
      queueMicrotask(callback);
      return 1;
    },
    message => waits.push(message)
  );
  await f.mcpForTurn();
  assert.equal(waits.length, 1);
  assert.equal(waits[0], 10000);
  finish({ servers: { slow: { ok: true, tools: [] } } });
});

test("MCP 件数上限：恰好 128 不折叠，超过才保全目录", () => {
  const { mcpOverflowServers } = load(["mcpOverflowServers"]);
  const inline = [
    { server: "small", count: 20 },
    { server: "big", count: 80 }
  ];
  assert.deepEqual(mcpOverflowServers(inline, 28, false), []);
  assert.deepEqual(mcpOverflowServers(inline, 29, false), ["big"]);
  assert.deepEqual(mcpOverflowServers(inline, 26, true), []);
  assert.deepEqual(mcpOverflowServers(inline, 27, true), ["big"]);
});

test("MCP 超限时目录与直接调用共存，恢复后还原且不改配置", () => {
  const f = load([
    "TOOLS",
    "mcp",
    "registerMcpTools",
    "mcpDirectory",
    "mcpFunctionName",
    `setup: (configs, warn) => {
      store.settings.mcpServers = configs;
      toast = warn;
      stageSync = () => {};
    }`
  ]);
  const configs = { big: { command: "big" }, small: { command: "small" } };
  const notices = [],
    spec = i => ({ name: "tool" + i, inputSchema: { type: "object" } });
  f.setup(configs, message => notices.push(message));
  f.mcp.servers = {
    big: { ok: true, tools: Array.from({ length: 130 }, (_, i) => spec(i)) },
    small: { ok: true, tools: [spec(0)] }
  };
  f.registerMcpTools();
  assert.deepEqual(f.mcp.overflow, ["big"]);
  assert.ok(f.TOOLS.has("mcp_describe") && f.TOOLS.has("mcp_call"));
  assert.ok(f.TOOLS.has(f.mcpFunctionName("small", "tool0")));
  assert.match(f.mcpDirectory(null), /tool129/);
  assert.equal(configs.big.load, undefined);
  assert.equal(notices.length, 0, "转按需不向用户提示");
  assert.ok([...f.TOOLS.values()].filter(tool => tool.run && tool.offer !== false).length <= 128);
  f.registerMcpTools();
  assert.equal(notices.length, 0);
  f.mcp.servers.big.tools = [spec(0)];
  f.registerMcpTools();
  assert.deepEqual(f.mcp.overflow, []);
  assert.ok(f.TOOLS.has(f.mcpFunctionName("big", "tool0")));
  assert.ok(!f.TOOLS.has("mcp_describe"));
});
