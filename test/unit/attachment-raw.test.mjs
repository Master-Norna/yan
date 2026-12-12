// 收入卷宗取的是落盘的原件，不是换壳后的预览副本：视频只留第一条视频与音轨（见 server/files.js 的 handleRaw 与 video.js），
// 预览继续走播放地址（不带 download）。这里用「缓存里已有预览」的路径验证取到的是哪一份字节
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import childProcess from "node:child_process";
import { createRequire } from "node:module";
import { resolveObjectURL } from "node:buffer";
import { load } from "./harness.mjs";

const require = createRequire(import.meta.url);
const createFiles = require("../../server/files.js");

async function serveAttachments(t, playable = (_req, file) => file, referenced = () => new Set()) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-attachment-raw-")),
    filesHome = path.join(base, "files");
  fs.mkdirSync(filesHome);
  const { routes } = createFiles({ filesHome: () => filesHome, playable, referenced });
  const server = http.createServer((req, res) => routes[`${req.method} ${req.url.split("?")[0]}`](req, res)).listen(0, "127.0.0.1");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(base, { recursive: true, force: true });
  });
  await new Promise(resolve => server.once("listening", resolve));
  const nativeFetch = globalThis.fetch,
    request = (url, options) => nativeFetch(new URL(url, `http://127.0.0.1:${server.address().port}`), options);
  const bridge = async (url, body) => {
    const res = await request(url, { method: "POST", body: JSON.stringify(body) }),
      data = await res.json();
    if (!res.ok) throw Error(data.error);
    return data;
  };
  const bridgeUpload = async (url, head, blob) => {
    const text = Buffer.from(JSON.stringify(head)),
      res = await request(`${url}?head=${text.length}`, { method: "POST", body: new Blob([text, blob]) }),
      data = await res.json();
    if (!res.ok) throw Error(data.error);
    return data;
  };
  const raw = id => request(`/api/files/raw?id=${id}&download=1`);
  const disk = {
    file: (name, bytes) => fs.writeFileSync(path.join(filesHome, name), bytes),
    directory: name => fs.mkdirSync(path.join(filesHome, name)),
    meta: (id, file) => disk.file(`${id}.json`, JSON.stringify({ id, kind: "text", name: `${id}.txt`, file }))
  };
  return { base, filesHome, request, bridge, bridgeUpload, raw, disk };
}

test("attachmentBody 取原件：视频有预览缓存时，交给卷宗的仍是上传的那一份", async t => {
  const { base, filesHome, request, disk } = await serveAttachments(t, (...args) => video.playable(...args)),
    cacheHome = path.join(base, "video-cache");
  fs.mkdirSync(cacheHome);
  const original = Buffer.from("original-transport-stream-with-extra-tracks"),
    preview = Buffer.from("preview-mp4-only-first-video-and-audio"),
    file = path.join(filesHome, "video.mp4");
  disk.file("video.mp4", original);
  disk.file("video.json", JSON.stringify({ id: "video", kind: "file", name: "recording.mp4", file: "video.mp4", mime: "video/mp4" }));
  // 让真实预览流程先填一次缓存，不在测试里另写一份缓存键算法。
  const convert = t.mock.method(childProcess, "execFile", (_exe, args, _options, done) => {
    fs.writeFileSync(args.at(-1), preview);
    queueMicrotask(() => done(null));
  });
  const video = require("../../server/video.js")({ cacheHome: () => cacheHome, ffmpeg: () => "ffmpeg" });
  assert.notEqual(await video.playable({ method: "GET" }, file, "recording.mp4"), file);
  // 浏览器 fetch 按页面同源解析根路径；Node 用本次测试的桥接地址补齐。
  t.mock.method(globalThis, "fetch", request);
  const api = load(["attachmentBody"]);
  const saved = Buffer.from(await (await api.attachmentBody("video")).arrayBuffer());
  assert.deepEqual(saved, original, "卷宗里的字节要与上传的原件一致");
  // 预览照旧走不带 download 的那一路，并复用已换壳的副本。
  const shown = Buffer.from(await (await request("/api/files/raw?id=video")).arrayBuffer());
  assert.deepEqual(shown, preview);
  assert.equal(convert.mock.callCount(), 1);
});

test("磁盘原件确认与真实下载一致，只查文件状态，不读原件", async t => {
  const { filesHome, bridge, raw, disk } = await serveAttachments(t);
  disk.meta("missing", "missing.txt");
  disk.meta("partial", "partial.txt");
  disk.file("partial.txt.42.run.tmp", "半截");
  disk.meta("badPointer", "badPointer.txt.42.run.tmp");
  disk.file("badPointer.txt.42.run.tmp", "半截");
  disk.meta("directory", "directory.txt");
  disk.directory("directory.txt");
  disk.meta("self", "self.JSON");
  disk.meta("busy", "busy.txt");
  disk.file("busy.txt", "存在，但暂不可读");
  const openSync = fs.openSync;
  t.mock.method(fs, "openSync", (file, ...args) => {
    if (file === path.join(filesHome, "busy.txt")) throw Object.assign(Error("模拟独占或权限不足"), { code: "EACCES" });
    return openSync(file, ...args);
  });
  disk.meta("fallback", "fallback.txt");
  disk.directory("fallback.aa");
  disk.file("fallback.aa.42.run.tmp", "半截");
  disk.file("fallback.zz", "旧原件");
  disk.meta("extensionless");
  disk.file("extensionless", "无扩展名");
  disk.meta("empty", "empty.tmp");
  disk.file("empty.tmp", "");
  disk.meta("json", "json.raw.json");
  disk.file("json.raw.json", "{}\n");
  disk.file("noMeta.txt", "只有原件");
  const available = { fallback: "旧原件", extensionless: "无扩展名", empty: "", json: "{}\n" },
    missing = ["missing", "partial", "badPointer", "directory", "self", "busy", "noMeta"],
    ids = [...missing, ...Object.keys(available)],
    metaPaths = new Set(ids.map(id => path.join(filesHome, `${id}.json`)));
  const readFileSync = fs.readFileSync;
  let originalReads = 0;
  const read = t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (typeof file === "string" && path.dirname(file) === filesHome && !metaPaths.has(file)) originalReads++;
    return readFileSync(file, ...args);
  });
  const stream = t.mock.method(fs, "createReadStream");
  const { has } = await bridge("/api/files/has", { ids });
  assert.equal(originalReads, 0);
  assert.equal(stream.mock.callCount(), 0);
  read.mock.restore();
  stream.mock.restore();
  assert.deepEqual(has, Object.keys(available));
  for (const id of ids) {
    const res = await raw(id),
      text = await res.text();
    assert.equal(res.status, id in available ? 200 : 404, id);
    if (res.ok) assert.equal(text, available[id], id);
  }
});

test("清扫只删过期临时文件，仍在用的 .tmp 原件和目录不动", async t => {
  const { filesHome, bridge, bridgeUpload, raw, disk } = await serveAttachments(t);
  await bridgeUpload("/api/files/put", { record: { id: "keep", kind: "text", name: "真正的附件.tmp" } }, new Blob(["正本"]));
  disk.file("keep.tmp.42.run.tmp", "半截");
  disk.directory("fake.txt.42.run.tmp");
  disk.directory("orphan.txt");
  const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  for (const name of fs.readdirSync(filesHome)) fs.utimesSync(path.join(filesHome, name), old, old);
  assert.deepEqual(await bridge("/api/files/clean", { keep: ["keep"] }), { removed: 0, bytes: 0 });
  assert.deepEqual(fs.readdirSync(filesHome).sort(), ["fake.txt.42.run.tmp", "keep.json", "keep.tmp", "orphan.txt"]);
  assert.equal(await (await raw("keep")).text(), "正本");
});

test("只有元数据时下载浏览器暂存；对齐补传成功才清，失败则保留", async t => {
  const { filesHome, bridge, bridgeUpload, raw, disk } = await serveAttachments(t);
  for (const id of ["repair", "blocked", "complete"]) disk.meta(id, `${id}.txt`);
  disk.file("repair.txt.42.run.tmp", "未收全");
  disk.directory("blocked.txt");
  disk.file("complete.txt", "磁盘正本");
  const staged = new Map(
      ["repair", "blocked", "complete"].map(id => [id, { id, kind: "text", name: `${id}.txt`, data: `浏览器暂存 ${id}` }])
    ),
    uploads = [],
    clicks = [],
    f = load([
      "downloadAttachment",
      "settleAttachmentStore",
      `setup: (post, upload, browser, click, files) => {
        bridge = post;
        bridgeUpload = upload;
        fileStoreRequest = browser;
        downloadHref = click;
        bootstrap.store = { root: 'test' };
        bootstrap.work = { files };
        chatsLoaded = true;
      }`
    ]);
  f.setup(
    bridge,
    async (url, head, blob) => {
      uploads.push(head.record.id);
      return bridgeUpload(url, head, blob);
    },
    async (_mode, operation) =>
      operation({ getAllKeys: () => [...staged.keys()], get: id => staged.get(id), delete: id => staged.delete(id) }),
    (href, name) => clicks.push({ href, name }),
    filesHome
  );
  await f.downloadAttachment("repair");
  assert.equal(clicks.length, 1);
  const [{ href, name }] = clicks;
  try {
    assert.equal(name, "repair.txt");
    assert.equal(await resolveObjectURL(href).text(), "浏览器暂存 repair");
  } finally {
    URL.revokeObjectURL(href);
  }
  await f.settleAttachmentStore(Promise.resolve(false));
  assert.deepEqual(uploads, ["repair", "blocked"]);
  assert.deepEqual([...staged.keys()], ["blocked"]);
  assert.equal(await (await raw("repair")).text(), "浏览器暂存 repair");
  assert.equal(await (await raw("complete")).text(), "磁盘正本");
  assert.equal((await raw("blocked")).status, 404);
});

test("浏览器暂存与内存缓存的同 id 附件按存储根隔离", async () => {
  const f = load([
    "getAttachment",
    "getAttachmentMeta",
    "attachmentSpillKey",
    `setup: (post, browser) => { bridge = post; fileStoreRequest = browser; bootstrap.store = { root: "A" }; }`,
    `move: root => { bootstrap.store = { root }; }`
  ]);
  const shelf = new Map([
    [f.attachmentSpillKey("A", "same"), { id: f.attachmentSpillKey("A", "same"), data: "A" }],
    [f.attachmentSpillKey("B", "same"), { id: f.attachmentSpillKey("B", "same"), data: "B" }]
  ]);
  f.setup(
    async () => ({}),
    async (_mode, operation) => operation({ get: key => shelf.get(key) })
  );
  assert.equal((await f.getAttachment("same")).data, "A");
  f.move("B");
  assert.equal((await f.getAttachmentMeta("same")).data, "B");
  f.move("C");
  assert.equal(await f.getAttachment("same"), null);
});

for (const at of ["回执", "打开 IndexedDB"]) {
  test(`附件确认期间换根（${at}），不按旧根结果清暂存`, async () => {
    const requests = [],
      removed = [],
      f = load([
        "settleAttachmentStore",
        `setup: (post, browser) => {
          bridge = post;
          fileStoreRequest = browser;
          bootstrap.store = { root: 'old' };
          bootstrap.work = { files: 'old/files' };
          chatsLoaded = true;
        }`,
        `move: () => { bootstrap.store = { root: 'new' }; bootstrap.work = { files: 'new/files' }; }`
      ]);
    f.setup(
      async (url, body) => {
        requests.push([url, body]);
        if (at === "回执") f.move();
        return { has: ["old-raw"] };
      },
      async (mode, action) => {
        await Promise.resolve();
        if (mode === "readwrite" && at === "打开 IndexedDB") f.move();
        return action({ getAllKeys: () => ["old-raw"], delete: id => removed.push(id) });
      }
    );
    await f.settleAttachmentStore(Promise.resolve(false));
    assert.deepEqual(requests, [["/api/files/has", { ids: ["old-raw"], root: "old" }]]);
    assert.deepEqual(removed, []);
  });
}

test("旧页面的清扫和删除不能移除其他页面已落盘引用的附件", async t => {
  const keep = new Set(["kept"]),
    { filesHome, bridge, bridgeUpload, raw } = await serveAttachments(t, undefined, () => keep);
  for (const id of ["kept", "orphan"]) {
    await bridgeUpload("/api/files/put", { record: { id, kind: "text", name: id + ".txt" } }, new Blob([id]));
  }
  const old = new Date(Date.now() - 2 * 86400000);
  for (const name of fs.readdirSync(filesHome)) fs.utimesSync(path.join(filesHome, name), old, old);
  assert.deepEqual(await bridge("/api/files/delete", { ids: ["kept"] }), { removed: 0, kept: ["kept"] });
  assert.deepEqual(await bridge("/api/files/clean", { keep: [] }), { removed: 1, bytes: 6 });
  assert.equal(await (await raw("kept")).text(), "kept");
  keep.clear();
  assert.deepEqual(await bridge("/api/files/delete", { ids: ["kept"] }), { removed: 1 });
});

for (const reply of [null, { removed: 0, kept: ["kept"] }]) {
  test(`删除回执为 ${reply ? "仍引用" : "失败"} 时保留浏览器暂存`, async () => {
    const removed = [],
      f = load([
        "deleteAttachment",
        `setup: (post, browser) => {
          bridge = post;
          fileStoreRequest = browser;
          bootstrap.store = { root: "old" };
        }`
      ]);
    f.setup(
      async () => {
        if (!reply) throw Error("桥接不在");
        return reply;
      },
      async (_mode, action) => action({ delete: key => removed.push(key) })
    );
    await f.deleteAttachment("kept");
    assert.deepEqual(removed, []);
  });
}

test("真实磁盘对话、冷行迹及草稿共同保护附件，任一正本读不全则不清", async t => {
  let store, chats;
  const { base, filesHome, bridge, disk } = await serveAttachments(
    t,
    undefined,
    () => new Set([...chats.attachmentRefs(), ...store.draftAttachmentRefs()])
  );
  const previous = process.env.YAN_HOME;
  try {
    process.env.YAN_HOME = base;
    store = require("../../server/store.js")();
  } finally {
    if (previous === undefined) delete process.env.YAN_HOME;
    else process.env.YAN_HOME = previous;
  }
  const paths = store.paths();
  chats = require("../../server/chats.js")({ chatsHome: () => paths.chats });
  fs.mkdirSync(paths.chats);
  const chat = path.join(paths.chats, "chat.json"),
    text = JSON.stringify({
      conversation: {
        id: "c",
        messages: [{ attachments: [{ id: "used" }], cold: { files: [{ id: "cold" }] } }],
        threads: [{ messages: [{ steps: [{ sub: { steps: [{ attachments: [{ id: "nested" }] }] } }] }] }]
      }
    });
  fs.writeFileSync(chat, text);
  fs.writeFileSync(paths.config, JSON.stringify({ drafts: { c: { attachments: [{ id: "draft" }] } } }));
  const old = new Date(Date.now() - 2 * 86400000),
    kept = ["used", "cold", "nested", "draft"];
  for (const id of [...kept, "unused"]) {
    disk.meta(id, `${id}.txt`);
    disk.file(`${id}.txt`, id);
    for (const name of [`${id}.json`, `${id}.txt`]) fs.utimesSync(path.join(filesHome, name), old, old);
  }
  assert.deepEqual((await bridge("/api/files/delete", { ids: kept })).kept, kept);
  fs.writeFileSync(chat, "{");
  await assert.rejects(bridge("/api/files/clean", { keep: [] }));
  assert.ok(fs.existsSync(path.join(filesHome, "unused.txt")));
  fs.writeFileSync(chat, text);
  await bridge("/api/files/clean", { keep: [] });
  assert.equal(fs.existsSync(path.join(filesHome, "unused.txt")), false);
  for (const id of kept) assert.ok(fs.existsSync(path.join(filesHome, `${id}.txt`)));
});

test("同 id 再传时元数据写入失败，旧原件和旧元数据都还在", async t => {
  const { filesHome, bridgeUpload, raw } = await serveAttachments(t);
  const record = { id: "replace", kind: "text", name: "old.txt" };
  await bridgeUpload("/api/files/put", { record }, new Blob(["old"]));
  const rename = fs.renameSync;
  const mock = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === path.join(filesHome, "replace.json")) throw Object.assign(Error("模拟提交失败"), { code: "EACCES" });
    return rename(from, to);
  });
  await assert.rejects(bridgeUpload("/api/files/put", { record }, new Blob(["new"])), /附件未能落盘/);
  mock.mock.restore();
  assert.equal(await (await raw("replace")).text(), "old");
  await bridgeUpload("/api/files/put", { record }, new Blob(["new"]));
  assert.equal(await (await raw("replace")).text(), "new");
});

test("只补缺的上传：同 id 已有原件时原样留着，缺的照旧补上", async t => {
  const { bridgeUpload, raw } = await serveAttachments(t),
    record = { id: "keep", kind: "text", name: "a.txt" };
  await bridgeUpload("/api/files/put", { record }, new Blob(["正本"]));
  const again = await bridgeUpload("/api/files/put", { record, onlyIfMissing: true }, new Blob(["另一份"]));
  assert.equal(again.skipped, true);
  assert.equal(await (await raw("keep")).text(), "正本");
  const fresh = await bridgeUpload(
    "/api/files/put",
    { record: { id: "fresh", kind: "text", name: "b.txt" }, onlyIfMissing: true },
    new Blob(["新件"])
  );
  assert.notEqual(fresh.skipped, true);
  assert.equal(await (await raw("fresh")).text(), "新件");
});

test("文本附件保留 GBK 与 UTF-16 原字节，正文仍可读，备份可原样恢复", async t => {
  const { bridge, bridgeUpload, raw } = await serveAttachments(t),
    f = load(["attachmentBlob"]);
  for (const [id, bytes] of [
    ["gbk", Buffer.from([0xc4, 0xe3, 0xba, 0xc3])],
    ["utf16", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("你好", "utf16le")])]
  ]) {
    await bridgeUpload("/api/files/put", { record: { id, kind: "text", name: "原件.txt" } }, new Blob([bytes]));
    const meta = (await bridge("/api/files/get", { id, meta: true })).record;
    assert.equal(meta.data, "你好");
    assert.equal(meta.rawData, undefined);
    const whole = (await bridge("/api/files/get", { id })).record;
    assert.equal(whole.data, "你好");
    assert.deepEqual(Buffer.from(await f.attachmentBlob(whole).arrayBuffer()), bytes);
    assert.deepEqual(Buffer.from(await (await raw(id)).arrayBuffer()), bytes);
    await bridgeUpload("/api/files/put", { record: { ...whole, id: id + "-restored" } }, f.attachmentBlob(whole));
    assert.deepEqual(Buffer.from(await (await raw(id + "-restored")).arrayBuffer()), bytes);
  }
  assert.equal(await f.attachmentBlob({ kind: "text", data: "旧备份" }).text(), "旧备份");
});

// 评审提的那一问：原件在、元数据缺了（上一回没提交完）。只补缺的上传既不能拿另一份盖掉原件，
// 也不能就这么走掉——把元数据补上，这一件才在存储根里查得到
test("只补缺的上传：原件在、元数据缺了，补上元数据指向原件，字节不动", async t => {
  const { filesHome, bridgeUpload, bridge, raw } = await serveAttachments(t),
    record = { id: "halves", kind: "text", name: "半份.txt" };
  await bridgeUpload("/api/files/put", { record }, new Blob(["正本"]));
  fs.rmSync(path.join(filesHome, "halves.json"));
  const again = await bridgeUpload("/api/files/put", { record, onlyIfMissing: true }, new Blob(["另一份"]));
  assert.equal(again.skipped, true);
  assert.equal(await (await raw("halves")).text(), "正本", "原件没有被另一份盖掉");
  const meta = JSON.parse(fs.readFileSync(path.join(filesHome, "halves.json"), "utf8"));
  assert.equal(meta.name, "半份.txt");
  assert.equal(meta.file, "halves.txt", "元数据指向原来那份原件");
  assert.equal(meta.bytes, Buffer.byteLength("正本"), "字数记的是原件的");
});
