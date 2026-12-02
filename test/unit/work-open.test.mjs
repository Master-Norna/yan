import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const first = "C:/one/A.md",
  second = "C:/one/B.md";

function fixture() {
  return load([
    "stage",
    "work",
    "workOpenPath",
    "workCloseTab",
    "workPinTab",
    "workSwitch",
    "bindWork",
    `setup: () => {
      const opened = [], nodes = new Map();
      document.querySelector = selector => {
        if (!nodes.has(selector)) {
          const listeners = {};
          nodes.set(selector, { listeners, addEventListener: (name, fn) => listeners[name] = fn });
        }
        return nodes.get(selector);
      };
      stageLocate = () => { throw Error("unexpected browser lookup"); };
      stageGo = () => { throw Error("unexpected browser navigation"); };
      bridge = () => { throw Error("unexpected bridge call"); };
      openFileViewer = async (source, name, trigger, host) => opened.push({ file: source.file, name, trigger, host });
      workPaint = () => {};
      workRefresh = async () => {};
      work.open = true;
      work.root = "C:/one";
      return { opened, node: document.querySelector };
    }`
  ]);
}

for (const connected of [false, true]) {
  test(`工作区点件落在游目这一栏里（浏览器连接：${connected}）`, () => {
    const f = fixture(),
      { opened, node } = f.setup();
    if (connected) f.stage.ws = {};
    f.bindWork();
    const row = { dataset: { workFile: first } };
    node("#stageWork").listeners.click({
      target: { closest: selector => (selector === "[data-work-file]" ? row : null) }
    });
    assert.deepEqual(opened, [{ file: first, name: "", trigger: row, host: "stage" }]);
    assert.equal(f.work.open, true);
    assert.equal(f.work.root, "C:/one");
    assert.equal(f.work.tabs[0].pinned, false);
    f.workOpenPath(second);
    assert.equal(opened[1].file, second);
    assert.equal(f.work.tabs.length, 1);
    f.workOpenPath(second, null, true);
    assert.equal(f.work.tabs[0].pinned, true);
    // pinning the active preview does not reload it
    assert.equal(opened.length, 2);
    f.workOpenPath(first);
    assert.equal(f.work.tabs.length, 2);
    assert.equal(f.work.active, 1);
    f.workOpenPath("C:/one/C.md");
    const tabPaths = Array.from(f.work.tabs, tab => tab.path);
    assert.deepEqual(tabPaths, [second, "C:/one/C.md"]);
    f.workPinTab(1);
    assert.equal(f.work.tabs[1].pinned, true);
    f.workCloseTab(1);
    assert.equal(f.work.tabs.length, 1);
    assert.equal(f.work.tabs[0].path, second);
    f.work.open = false;
    const count = opened.length;
    f.workOpenPath(first);
    assert.equal(opened.length, count);
  });
}

test("再点当前功能收起侧栏，换功能自动展开", () => {
  const f = fixture();
  f.setup();
  f.workSwitch("list");
  assert.equal(f.work.collapsed, true);
  f.workSwitch("list");
  assert.equal(f.work.collapsed, false);
  f.workSwitch("changes");
  assert.equal(f.work.mode, "changes");
  assert.equal(f.work.collapsed, false);
  f.workSwitch("changes");
  assert.equal(f.work.collapsed, true);
  f.workSwitch("list");
  assert.equal(f.work.collapsed, false);
});

test("改动面点件看这一答的改动，不打开原件", () => {
  const f = load([
    "work",
    "workOpenPath",
    `setup: () => {
      const shown = [];
      showInFileViewer = (title, html, trigger, seal, host) => shown.push({ title, html, trigger, seal, host });
      openFileViewer = async source => shown.push({ file: source.file, host: "file" });
      currentConversation = () => ({ id: "c", workdir: "C:/one", messages: [{ role: "assistant" }] });
      workDiffHtml = () => '<div class="file-viewer-text change-diff">DIFF</div>';
      workPaint = () => {};
      work.open = true;
      work.mode = "changes";
      return shown;
    }`
  ]);
  const shown = f.setup(),
    row = { dataset: { workFile: first } };
  f.workOpenPath(first, row);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].host, "stage");
  assert.match(shown[0].title, /这一答的改动/);
  assert.equal(shown[0].seal, "览");
  assert.match(shown[0].html, /tool-diff|change-diff/);
  assert.equal(shown[0].trigger, row);
});

test("这一答的改动按条按步的先后排，相对路按原步骤目录配对", () => {
  const f = load(["workDiffHtml"]),
    message = {
      steps: [
        {
          name: "write_file",
          status: "done",
          arguments: "{}",
          result: "已写入",
          written: "# 一\n",
          root: "C:/one",
          change: { path: "A.md", created: true }
        },
        {
          name: "edit_file",
          status: "done",
          arguments: "{}",
          result: "已修改",
          previous: "# 一\n",
          written: "# 二\n",
          change: { path: `${first}` }
        },
        {
          name: "edit_file",
          status: "done",
          arguments: "{}",
          result: "别处",
          previous: "a\n",
          written: "b\n",
          root: "D:/else",
          change: { path: "A.md" }
        }
      ]
    },
    html = f.workDiffHtml(message, first);
  assert.equal((html.match(/tool-diff/g) || []).length, 2);
  assert.match(html, /已写入/);
  assert.match(html, /已修改/);
  assert.doesNotMatch(html, /别处/);
  assert.match(f.workDiffHtml(message, "C:/one/none.md"), /此件没有记下改动/);
});

test("改动相对路按原步骤目录落地，与当前簿录所处目录无关，文件名不经网址解析", async () => {
  const f = load([
    "work",
    "workRefresh",
    "workChangeRows",
    `setup: () => {
      const paths = [];
      const files = [
        {path:".yan/报告 #1%.md", created:true},
        {path:"C:/one/.yan/报告 #1%.md"},
        {path:"D:/else/other.txt"},
        {path:"sandbox:/not-local.md"}
      ];
      currentConversation = () => ({workdir:"C:/one", messages: [{role:"assistant", steps: files.map(change => ({status:"done", root:"C:/one", change}))}]});
      work.root = "C:/one/sub";
      work.mode = "changes";
      workPaint = () => {};
      bridge = async (route, body) => {
        if (route !== "/api/archive/stat") throw Error("unexpected route");
        paths.push(...body.paths);
        return {entries: body.paths.map(() => ({kind:"file", size:42}))};
      };
      return paths;
    }`
  ]);
  const paths = f.setup();
  await f.workRefresh();
  assert.deepEqual(paths, ["C:/one/.yan/报告 #1%.md", "D:/else/other.txt"]);
  assert.deepEqual(
    f.workChangeRows().map(r => [r.path, r.state, r.size]),
    [
      ["C:/one/.yan/报告 #1%.md", "add", 42],
      ["D:/else/other.txt", "mod", 42],
      ["sandbox:/not-local.md", "", null]
    ]
  );
});

test("改动列表和文件状态使用同一趟快照，显式刷新才整批换上", async () => {
  const f = load([
    "work",
    "workRefresh",
    "workChangeRows",
    `setup: () => {
      const files = [{path:"C:/one/A.md"}];
      currentConversation = () => ({workdir:"C:/one", messages: [{role:"assistant", steps: files.map(change => ({status:"done", root:"C:/one", change}))}]});
      workPaint = () => {};
      bridge = async (route, {paths}) => ({entries: paths.map(() => ({kind:"file"}))});
      work.mode = "changes";
      return files;
    }`
  ]);
  const files = f.setup();
  await f.workRefresh();
  files.push({ path: second, created: true });
  assert.deepEqual(
    f.workChangeRows().map(r => [r.path, r.state]),
    [[first, "mod"]]
  );
  await f.workRefresh();
  assert.deepEqual(
    f.workChangeRows().map(r => [r.path, r.state]),
    [
      [first, "mod"],
      [second, "add"]
    ]
  );
});

test("改动面分成 16 件一批顺序过桥，单件状态不相互覆盖，断掉一批也继续", async () => {
  const f = load([
    "work",
    "workRefresh",
    "workChangeRows",
    `setup: (files, ask) => {
      work.mode = "changes";
      currentConversation = () => ({workdir:"C:/one", messages: [{role:"assistant", steps: files.map(change => ({status:"done", root:"C:/one", change}))}]});
      workPaint = () => {};
      bridge = ask;
    }`
  ]);
  const files = Array.from({ length: 33 }, (_, i) => ({ path: `C:/one/${String(i).padStart(2, "0")}.md`, created: i === 0 })),
    paths = files.map(file => file.path),
    calls = [],
    firstBatch = Promise.withResolvers();
  f.setup(files, async (route, body, signal) => {
    calls.push({ route, body, signal });
    if (calls.length === 1) return firstBatch.promise;
    if (calls.length === 2) throw Error("断线");
    return { entries: [{ kind: "file", size: 99 }] };
  });
  const refresh = f.workRefresh();
  assert.deepEqual(
    calls.map(call => call.body),
    [{ paths: paths.slice(0, 16) }]
  );
  assert.equal(f.work.full, false);
  firstBatch.resolve({
    entries: [{ kind: "file", size: 0 }, { kind: "missing" }, { kind: "unreadable" }, ...Array(13).fill(null)]
  });
  await refresh;
  assert.deepEqual(
    calls.map(call => call.body.paths),
    [paths.slice(0, 16), paths.slice(16, 32), paths.slice(32)]
  );
  assert.ok(calls.every(call => call.route === "/api/archive/stat" && call.signal instanceof AbortSignal));
  assert.equal(f.work.error, "");
  assert.equal(f.work.changeEntries.get(paths[2]), null);
  assert.deepEqual(
    f.workChangeRows().map(row => [row.path, row.state, row.size ?? null]),
    paths.map((path, i) => [path, ...(i === 0 ? ["add", 0] : i === 1 ? ["missing", null] : i === 32 ? ["mod", 99] : ["", null])])
  );
});

for (const change of ["reply", "mode"]) {
  test(`改动面的旧批次回包不跨${change === "reply" ? "答" : "面"}，也不再发后续批次`, async () => {
    const f = load([
      "work",
      "workRefresh",
      "workSwitch",
      "workSyncConversation",
      `setup: (chat, ask) => {
        work.mode = "changes";
        work.open = true;
        work.root = chat.workdir;
        work.context = JSON.stringify([chat.id, chat.workdir]);
        currentConversation = () => chat;
        workPaint = () => {};
        bridge = ask;
      }`
    ]);
    const paths = Array.from({ length: 17 }, (_, i) => `C:/one/old-${i}.md`),
      reply = (id, paths) => ({ role: "assistant", id, steps: paths.map(path => ({ status: "done", change: { path } })) }),
      chat = { id: "same-chat", workdir: "C:/one", messages: [reply("old", paths)] },
      late = Promise.withResolvers(),
      requests = [];
    f.setup(chat, async (route, body) => {
      requests.push({ route, body });
      if (route === "/api/archive/list") return { entries: [{ name: "dir-view" }] };
      if (body.paths?.[0] === second) return { entries: [{ kind: "file", size: 123 }] };
      return late.promise;
    });
    const refresh = f.workRefresh();
    if (change === "reply") {
      chat.messages.push(reply("new", [second]));
      f.workSyncConversation();
    } else f.workSwitch("list");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.work.full, true);
    late.resolve({ entries: paths.slice(0, 16).map(() => ({ kind: "missing" })) });
    await refresh;
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[0], { route: "/api/archive/stat", body: { paths: paths.slice(0, 16) } });
    if (change === "reply") {
      assert.deepEqual(requests[1], { route: "/api/archive/stat", body: { paths: [second] } });
      assert.deepEqual(
        f.work.changeFiles.map(file => file.path),
        [second]
      );
      assert.deepEqual([...f.work.changeEntries.values()], [{ kind: "file", size: 123 }]);
    } else {
      assert.equal(requests[1].route, "/api/archive/list");
      assert.deepEqual(f.work.entries, [{ name: "dir-view" }]);
      assert.deepEqual(f.work.changeFiles, []);
      assert.equal(f.work.changeEntries.size, 0);
    }
  });
}

test("当前缺件不冒充本答删除，历史写入仍可查；下载没有快照时给出明确提示", () => {
  const f = load(["work", "workChangeRows", "workDiffHtml", `setup: () => { currentConversation = () => ({workdir: "C:/one"}); }`]);
  f.setup();
  const message = {
    steps: [
      {
        name: "write_file",
        status: "done",
        arguments: "{}",
        result: "已写入",
        written: "hello",
        root: "C:/one",
        change: { path: first, created: true, added: 1, removed: 0 }
      },
      {
        name: "download_file",
        status: "done",
        arguments: "{}",
        result: "5 MB",
        root: "C:/one",
        change: { path: second, created: true, added: 0, removed: 0 }
      }
    ]
  };
  f.work.full = true;
  f.work.changeFiles = [
    { path: first, created: true },
    { path: second, created: true }
  ];
  f.work.changeEntries.set(first, { kind: "missing" });
  f.work.changeEntries.set(second, { kind: "file" });
  assert.deepEqual(
    f.workChangeRows().map(row => [row.path, row.state]),
    [
      [first, "missing"],
      [second, "add"]
    ]
  );
  const history = f.workDiffHtml(message, first);
  assert.match(history, /文件当前不存在/);
  assert.match(history, /hello/);
  assert.match(history, /work-diff-head/);
  const download = f.workDiffHtml(message, second);
  assert.match(download, /未记录此操作的文本差异/);
  assert.doesNotMatch(download, /work-diff-head/);
  assert.doesNotMatch(download, /文件当前不存在/);
});
