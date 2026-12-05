import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("工作区改动以原步骤落脚处归并，不拿现目录猜旧路径", () => {
  const f = load(["workChangedFiles", "changeStats", "setChat: chat => { currentConversation = () => chat; }"]);
  const step = (root, file, created = false) => ({
    status: "done",
    root,
    change: { path: file, created }
  });
  const chat = {
    workdir: "/new",
    messages: [
      { role: "assistant", id: "old", steps: [step("/old", "historical.txt")] },
      {
        role: "assistant",
        id: "new",
        status: "streaming",
        steps: [
          step("/old", "same.txt", true),
          step("/new", "same.txt"),
          step("/new", "/old/same.txt"),
          step("", "unknown.txt"),
          step("", "/absolute.txt")
        ]
      }
    ]
  };
  f.setChat(chat);
  assert.deepEqual(f.workChangedFiles(), [
    { path: "/old/same.txt", created: true },
    { path: "/new/same.txt", created: false },
    { path: "unknown.txt", created: false },
    { path: "/absolute.txt", created: false }
  ]);
  const rows = f.workChangedFiles();
  const stats = f.changeStats(chat.messages[1]);
  const paths = rows.map(row => row.path);
  const statPaths = stats.files.map(file => file.path);
  assert.deepEqual(paths, statPaths);
});

test("同一目录换对话只换改动归属，不重置页签与展开；换到别的目录才换根", () => {
  const f = load([
    "work",
    "workFollowConversation",
    `setup: () => {
      let chat = { id: "甲一", workdir: "/x" };
      currentConversation = () => chat;
      work.root = "/x";
      work.context = { id: "甲一", root: "/x" };
      work.tabs = [{ path: "/x/keep.md", diff: false, raw: false, pinned: true }];
      work.active = 0;
      work.expanded = new Set(["/x/子"]);
      return next => { chat = next; };
    }`,
    `rootSets: () => {
      const sets = [];
      workSetRoot = root => sets.push(root);
      return sets;
    }`
  ]);
  const setChat = f.setup();
  const rootSets = f.rootSets();
  // 同一目录换到另一段：调用方要换「改动」所属，但树、页签与展开都留着
  setChat({ id: "甲二", workdir: "/x" });
  assert.equal(f.workFollowConversation(), true);
  assert.deepEqual(rootSets, []);
  assert.deepEqual(
    f.work.tabs.map(tab => tab.path),
    ["/x/keep.md"]
  );
  assert.equal(f.work.active, 0);
  assert.deepEqual([...f.work.expanded], ["/x/子"]);
  assert.deepEqual(f.work.context, { id: "甲二", root: "/x" });
  // 换到别的目录：才换根
  setChat({ id: "乙一", workdir: "/y" });
  assert.equal(f.workFollowConversation(), true);
  assert.deepEqual(rootSets, ["/y"]);
  // 同一段重画：不做事
  assert.equal(f.workFollowConversation(), false);
});

test("开始新答立即清掉旧答改动及 diff 页签，普通文件页签保留并接着选中", async () => {
  const f = load([
    "work",
    "workRefresh",
    "workSyncChangeReply",
    "workChangeRows",
    `setup: () => {
      const chat = { messages: [{ id: "old", role: "assistant", status: "complete", steps: [
        { status: "done", change: { path: "/old.txt", added: 1, removed: 0 } }
      ] }] };
      currentConversation = () => chat;
      workPaint = () => {};
      workCloseViewer = () => {};
      bridge = async () => ({ kind: "file" });
      work.mode = "changes";
      return chat;
    }`
  ]);
  const chat = f.setup();
  await f.workRefresh();
  const paths = () => f.workChangeRows().map(row => row.path);
  assert.deepEqual(paths(), ["/old.txt"]);
  f.work.tabs = [
    { path: "/keep.txt", diff: false },
    { path: "/old.txt", diff: true }
  ];
  f.work.active = 1;
  chat.messages.push({ id: "new", role: "assistant", status: "streaming", steps: [] });
  assert.equal(f.workSyncChangeReply(), true);
  assert.deepEqual(f.workChangeRows(), []);
  const tabPaths = f.work.tabs.map(tab => tab.path);
  assert.deepEqual(tabPaths, ["/keep.txt"]);
  // 撤掉的正是当前那张 diff：接着选中最近的普通页签，别把内容区留空（只在同一棵树里换答时如此，换根仍清空）
  assert.equal(f.work.active, 0);
  assert.equal(f.work.tabs[f.work.active].path, "/keep.txt");
  chat.messages[1].steps.push({ status: "done", change: { path: "/new.txt", added: 1, removed: 0 } });
  await f.workRefresh();
  assert.deepEqual(paths(), ["/new.txt"]);
  chat.messages[1].status = "complete";
  assert.equal(f.workSyncChangeReply(), false);
});
