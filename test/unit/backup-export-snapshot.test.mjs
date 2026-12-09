// 导出走页面的真实副本、冷行迹和附件读取路径；只控制桥接回执与下载落点。
import test from "node:test";
import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { load } from "./harness.mjs";

const meta = (id, name) => ({ id, name, kind: "text", mime: "text/plain", size: 3 });
const original = file => ({ ...file, data: "abc" });

function setup(t, { conversations = [], drafts = {}, pending = [], trail, get }) {
  const notes = [],
    downloads = [],
    requests = [];
  t.mock.method(globalThis, "fetch", async (path, options) => {
    const body = JSON.parse(options.body);
    if (path === "/api/chats/trail/get") return Response.json(await trail(body));
    if (path === "/api/files/get") {
      requests.push(body.id);
      return Response.json({ record: get(body.id) || null });
    }
    assert.fail(`未预期的桥接请求：${path}`);
  });
  const page = load([
    "exportData",
    "detachConversation",
    `current: () => store`,
    `prepare: ({conversations, drafts, pending, notes, downloads}) => {
      bootstrap.store = { root: "test" };
      bootstrap.work = { chats: "test/chats", files: "test/files" };
      store.conversations = conversations;
      store.drafts = drafts;
      pendingAttachments = pending;
      openFileDb = async () => { throw Error("没有浏览器暂存"); };
      toast = (text, duration) => notes.push({ text, duration });
      downloadHref = href => downloads.push(href);
    }`
  ]);
  page.prepare({ conversations, drafts, pending, notes, downloads });
  async function downloaded() {
    assert.equal(downloads.length, 1);
    const [href] = downloads;
    try {
      return JSON.parse(await resolveObjectURL(href).text());
    } finally {
      URL.revokeObjectURL(href);
    }
  }
  return { page, notes, requests, downloaded };
}

for (const available of [true, false]) {
  test(`等冷行迹时删掉已取副本的对话：原件${available ? "尚在就带上" : "不在就按副本的名字报缺"}`, async t => {
    const messageFile = meta("chat-file", "对话原件.txt"),
      helperFile = meta("helper-file", "帮手原件.txt"),
      first = { id: "first", messages: [{ id: "u", role: "user", attachments: [messageFile] }] },
      second = {
        id: "second",
        messages: [
          {
            id: "a",
            role: "assistant",
            status: "complete",
            steps: [{ status: "done", sub: { id: "helper", status: "complete" } }],
            cold: { key: "cold-key", files: [{ id: helperFile.id, size: helperFile.size }] }
          }
        ]
      },
      waiting = Promise.withResolvers(),
      receipt = Promise.withResolvers();
    let found = true;
    const f = setup(t, {
      conversations: [first, second],
      trail: body => {
        waiting.resolve(body);
        return receipt.promise;
      },
      get: id => (id === helperFile.id ? original(helperFile) : id === messageFile.id && found ? original(messageFile) : null)
    });
    const done = f.page.exportData(true);
    try {
      const read = await Promise.race([waiting.promise, done.then(() => assert.fail("导出未等待读取冷行迹"))]);
      assert.equal(read.id, second.id);
      assert.deepEqual(read.keys, ["cold-key"]);
      f.page.detachConversation(first);
      found = available; // 桥接此时可能尚未清掉原件，也可能已经清掉。
      assert.deepEqual(
        f.page.current().conversations.map(c => c.id),
        [second.id]
      );
      assert.deepEqual(f.requests, []);
    } finally {
      receipt.resolve({
        pieces: { "cold-key": { reasoning: "已取回的思绪", subs: { helper: { steps: [{ attachments: [helperFile] }] } } } }
      });
      await done;
    }
    const backup = await f.downloaded();
    assert.deepEqual(backup.conversations[0].messages[0].attachments, [messageFile]);
    const answer = backup.conversations[1].messages[0];
    assert.equal(answer.reasoning, "已取回的思绪");
    assert.equal(answer.cold, undefined);
    assert.deepEqual(answer.steps[0].sub.steps[0].attachments, [helperFile]);
    assert.equal(second.messages[0].steps[0].sub.steps, undefined, "不把冷行迹接回活库");
    assert.deepEqual(f.requests, [messageFile.id, helperFile.id]);
    assert.deepEqual(backup.attachments, available ? [original(messageFile), original(helperFile)] : [original(helperFile)]);
    if (available) assert.doesNotMatch(f.notes.at(-1).text, /未能取到/);
    else {
      assert.match(f.notes.at(-1).text, /含 1 件附件原件.*1 件附件原件未能取到：对话原件\.txt/);
      assert.equal(f.notes.at(-1).duration, 8000);
    }
  });
}

test("草稿只认备份里写下的附件，等待原件时改稿不改清单与缺件名", async t => {
  const keep = meta("keep", "草稿原件.txt"),
    missing = meta("missing", "旧稿缺件.txt"),
    later = meta("later", "新稿原件.txt"),
    pending = meta("pending", "只在待发状态的原件.txt");
  const f = setup(t, {
    drafts: { draft: { text: "旧稿", attachments: [keep, missing, keep] } },
    pending: [pending],
    get: id => {
      if (id !== keep.id) return null;
      f.page.current().drafts.draft = { text: "新稿", attachments: [later] };
      return original(keep);
    }
  });
  await f.page.exportData(true);
  const backup = await f.downloaded();
  assert.equal(f.page.current().drafts.draft.text, "新稿");
  assert.deepEqual(backup.drafts.draft, { text: "旧稿", attachments: [keep, missing, keep] });
  assert.deepEqual(f.requests, [keep.id, missing.id]);
  assert.deepEqual(backup.attachments, [original(keep)]);
  assert.match(f.notes.at(-1).text, /1 件附件原件未能取到：旧稿缺件\.txt/);
});
