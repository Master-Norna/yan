// 大附件：单件放到 256 MB；发问时只取用得着的——抽出正文的只取正文，没抽出的往后各问不取原件，这一问过大的给本机路径
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
import { load } from "./harness.mjs";
const createFiles = createRequire(import.meta.url)("../../server/files.js");

const MB = 1024 * 1024;
function engine(records) {
  const calls = [],
    f = load(["messageForApi", "setup:(fn,whole)=>{bridge=fn;getAttachment=whole;}"]);
  f.setup(
    async (route, body) => {
      calls.push([route, body.id, body.purpose || (body.meta ? "meta" : "whole")]);
      if (route === "/api/files/path") return { path: `D:\\言\\附件\\${body.id}` };
      const { data, ...meta } = records[body.id];
      return { record: (body.meta || body.purpose === "history") && meta.kind !== "text" ? meta : records[body.id] };
    },
    async id => {
      calls.push(["whole", id]);
      return records[id];
    }
  );
  return { ...f, calls };
}
const text = entry => entry.content.map(part => part.text || "").join("\n");

test("抽出正文的文档：这一问与往后各问都只取正文，不取原件", async () => {
  const doc = { id: "pdf1", name: "书.pdf", kind: "file", mime: "application/pdf", size: 200 * MB, extracted: true };
  const f = engine({ pdf1: { ...doc, data: "data:application/pdf;base64,AAAA", extractedText: "第 1 页\n正文" } });
  for (const latest of [true, false])
    assert.match(text(await f.messageForApi({ role: "user", content: "读", attachments: [doc] }, latest)), /正文/);
  assert.deepEqual(f.calls, [
    ["/api/files/get", "pdf1", "meta"],
    ["/api/files/get", "pdf1", "history"]
  ]);
});

test("没抽出正文的文件：往后各问不取原件；这一问过大的给本机路径，小的照旧整份送", async () => {
  const big = { id: "bin1", name: "录像.bin", kind: "file", mime: "application/octet-stream", size: 100 * MB, extracted: false },
    small = { id: "bin2", name: "小.bin", kind: "file", mime: "application/octet-stream", size: 1024, extracted: false };
  const f = engine({ bin2: { ...small, data: "data:application/octet-stream;base64,AAAA" } });
  const old = await f.messageForApi({ role: "user", content: "看", attachments: [big, small] }, false);
  assert.match(text(old), /先前发过/);
  assert.deepEqual(f.calls, []);
  const latest = await f.messageForApi({ role: "user", content: "看", attachments: [big, small] }, true);
  assert.match(text(latest), /D:\\言\\附件\\bin1/);
  assert.ok(latest.content.some(part => part.type === "file" && part.file.filename === "小.bin"));
  assert.ok(!f.calls.some(([route, id]) => route === "whole" && id === "bin1"), JSON.stringify(f.calls));
});

test("桥接：meta 只回元数据与抽出的正文，文本附件照给正文", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yan-meta-"));
  const { post, upload, close } = await serveFiles(root);
  try {
    await upload(
      { record: { id: "d1", kind: "file", name: "a.pdf", mime: "application/pdf", extractedText: "正文" } },
      Buffer.from([0, 0, 0])
    );
    await upload({ record: { id: "t1", kind: "text", name: "a.txt" } }, Buffer.from("全文"));
    const doc = (await post("/api/files/get", { id: "d1", meta: true })).record;
    assert.equal(doc.data, undefined);
    assert.equal(doc.extractedText, "正文");
    assert.equal((await post("/api/files/get", { id: "t1", meta: true })).record.data, "全文");
    assert.equal((await post("/api/files/get", { id: "d1" })).record.data, "data:application/pdf;base64,AAAA");
  } finally {
    await close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// 对拍实际送模历史：同一路由，另一组把摘录请求改回旧的 meta 请求，让页面按旧法截取。
function historyPage(bridge, shelf = new Map()) {
  const f = load([
    "historyForApi",
    "getAttachment",
    "getAttachmentMeta",
    "attachmentSpillKey",
    `setup: (post, browser) => { bridge = post; fileStoreRequest = browser; bootstrap.store = { root: "fixture" }; }`
  ]);
  f.setup(bridge, async (_mode, operation) => operation({ get: key => shelf.get(key) }));
  return f;
}
const dialogue = attachments => [
  { id: "old", role: "user", content: "上次读", attachments },
  { id: "new", role: "user", content: "接着读" }
];

test("历史附件：真实桥接只回 3000 字与全文长度，送模历史与整文裁摘逐字相同", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yan-history-"));
  const { post, upload, close } = await serveFiles(root);
  t.after(async () => {
    await close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const boundary = "字".repeat(3000),
    unicode = "字".repeat(2999) + "😀\r\n末尾",
    book = "第 1 页\n" + "章".repeat(300000) + "书尾";
  const attachments = [];
  const record = (id, kind = "text", extra = {}) => {
    const file = { id, kind, name: `${id}.${kind === "text" ? "txt" : "pdf"}`, size: 999, ...extra };
    attachments.push(file);
    return file;
  };
  for (const [id, bytes] of [
    ["large", Buffer.alloc(8 * MB, "a")],
    ["boundary", Buffer.from(boundary)],
    ["empty", Buffer.alloc(0)],
    // ASCII 开头无法判定后段是 GBK；用切过的字节猜全文长度也会错。
    ["gbk", Buffer.concat([Buffer.alloc(2999, "a"), Buffer.from([0xc4, 0xe3, 0xba, 0xc3])])],
    ["utf16le", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(unicode, "utf16le")])],
    ["utf16be", Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(unicode, "utf16le").swap16()])]
  ]) {
    assert.equal((await upload({ record: record(id) }, bytes)).id, id);
  }
  // 老件没有 file 指针；消息上的名字与磁盘上的不同，送模仍用原先的磁盘元数据。
  fs.writeFileSync(path.join(root, "legacy.txt"), "老件\r\n正文");
  fs.writeFileSync(path.join(root, "legacy.json"), JSON.stringify({ ...record("legacy"), name: "旧名.txt" }));
  // 抽取的正文可以独立于原件存活；但文本缺原件不能冒充空正文。
  await upload({ record: { ...record("book", "file", { extracted: true }), extractedText: book } }, Buffer.from("raw"));
  fs.rmSync(path.join(root, "book.pdf"));
  fs.writeFileSync(path.join(root, "no-raw.json"), JSON.stringify(record("no-raw")));
  fs.writeFileSync(path.join(root, "no-text.json"), JSON.stringify(record("no-text", "file", { extracted: true })));
  record("not-found");

  const gets = [],
    full = new Map(),
    page = historyPage(async (route, body) => {
      const result = await post(route, body);
      if (route === "/api/files/get") gets.push({ body, result });
      return result;
    }),
    reference = historyPage(async (route, body) => {
      if (route !== "/api/files/get") return post(route, body);
      const result = await post(route, { id: body.id, meta: true });
      full.set(body.id, result);
      return result;
    }),
    source = dialogue(attachments),
    sent = await page.historyForApi(source, "new");
  assert.deepEqual(sent, await reference.historyForApi(source, "new"));
  const notes = text(sent[0]);
  assert.ok(notes.includes(`--- 附件：boundary.txt（文本；本机原件：${path.join(root, "boundary.txt")}）---\n${boundary}\n`));
  assert.ok(notes.includes("--- 附件：empty.txt（文本；本机原件："));
  assert.ok(notes.includes("旧名.txt（文本；本机原件："));
  assert.ok(notes.includes("老件\r\n正文"));
  assert.ok(notes.includes("你\n[全文共 3001 字"));
  assert.ok(notes.includes(unicode.slice(0, 3000) + `\n[全文共 ${unicode.length} 字`));
  assert.ok(notes.includes(`--- 附件：book.pdf（本机提取，开头）---\n${book.slice(0, 3000)}\n[全文共 ${book.length} 字`));
  assert.match(notes, /文件：no-text\.pdf.*原件已不在上下文中/);
  assert.match(notes, /附件 no-raw\.txt 的原件已找不到/);
  assert.match(notes, /附件 not-found\.txt 的原件已找不到/);

  assert.deepEqual(
    gets.map(({ body }) => [body.id, body.purpose]),
    attachments.map(({ id }) => [id, "history"])
  );
  for (const [id, field, length] of [
    ["large", "data", 8 * MB],
    ["book", "extractedText", book.length],
    ["gbk", "data", 3001],
    ["utf16le", "data", unicode.length],
    ["utf16be", "data", unicode.length]
  ]) {
    const { result } = gets.find(get => get.body.id === id);
    assert.equal(result.textLength, length, id);
    assert.equal(result.record[field].length, 3000, id);
    assert.deepEqual(Object.keys(result.record).sort(), [field, "id", "kind", "name", "size"].sort(), id);
    assert.ok(Buffer.byteLength(JSON.stringify(result)) < 10000, id);
  }
  // sendJson 按此序列化；只比较长文本文档的响应体，不把路径查询或运行时算进去。
  const jsonBytes = result => Buffer.byteLength(JSON.stringify(result));
  for (const id of ["large", "book"]) {
    const before = jsonBytes(full.get(id)),
      after = jsonBytes(gets.find(get => get.body.id === id).result);
    assert.ok(after < before / 50);
    t.diagnostic(`${id}: ${before} → ${after} B`);
  }
  const latest = await page.historyForApi([{ ...source[0], attachments: [attachments.find(file => file.id === "gbk")] }], "old", 10000);
  assert.match(text(latest[0]), /你好$/);
  assert.equal((await page.getAttachmentMeta("book")).extractedText, book);
  assert.equal((await page.getAttachment("gbk")).rawData.startsWith("data:"), true);
});

test("历史附件：内存、根下暂存、旧 id 暂存与直接内联走原先的裁摘，全文未被替换", async () => {
  const data = "缓存".repeat(1600) + "文末",
    record = (id, extra = {}) => ({ id, kind: "text", name: `${id}.txt`, size: 10, ...extra }),
    shelf = new Map(),
    requests = [],
    page = historyPage(async (route, body) => {
      requests.push([route, body]);
      throw Error("磁盘上没有");
    }, shelf),
    cache = record("cache"),
    staged = record("staged", { kind: "file", name: "staged.pdf", extracted: true }),
    legacy = record("legacy"),
    inline = record("inline", { data }),
    key = page.attachmentSpillKey("fixture", staged.id);
  shelf.set(legacy.id, { ...legacy, data });
  shelf.set(cache.id, { ...cache, data });
  shelf.set(key, { ...staged, id: key, extractedText: data });
  await page.getAttachment(cache.id); // 从旧暂存把完整记录放进页面内存缓存
  shelf.delete(cache.id);
  requests.length = 0;
  const sent = await page.historyForApi(dialogue([cache, staged, legacy, inline]), "new"),
    expected = await page.historyForApi(
      dialogue(
        [cache, staged, legacy, inline].map(file => (file === staged ? { ...file, extractedText: data, data: "" } : { ...file, data }))
      ),
      "new"
    );
  assert.deepEqual(sent, expected);
  assert.match(text(sent[0]), /staged\.pdf（本机提取，开头）/);
  assert.equal(text(sent[0]).split(`全文共 ${data.length} 字`).length - 1, 4);
  assert.deepEqual(
    requests.filter(([route]) => route === "/api/files/get").map(([, body]) => [body.id, body.purpose]),
    [
      ["staged", "history"],
      ["legacy", "history"]
    ]
  );
  assert.equal((await page.getAttachmentMeta(cache.id)).data, data);
  assert.equal((await page.getAttachmentMeta(staged.id)).extractedText, data);
  assert.equal((await page.getAttachmentMeta(legacy.id)).data, data);
});

test("桥接：原件直传——说明之后的字节边收边写，正本与发来的一字不差；没收全的不留半截", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yan-upload-"));
  const { post, upload, port, close } = await serveFiles(root);
  try {
    const bytes = Buffer.alloc(3 * MB + 7);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) & 255;
    const done = await upload(
      { record: { id: "b1", kind: "file", name: "大.bin", mime: "application/octet-stream", size: bytes.length } },
      bytes
    );
    assert.deepEqual(done, { id: "b1", bytes: bytes.length });
    assert.deepEqual(fs.readFileSync((await post("/api/files/path", { id: "b1" })).path), bytes);
    // 说明写着有这么长，却只送来一半：报错，目录里不留半截（连临时文件）
    const head = Buffer.from(JSON.stringify({ record: { id: "b2", kind: "file", name: "半.bin" } }));
    const half = await fetch(`http://127.0.0.1:${port}/api/files/put?head=${head.length + 50}`, { method: "POST", body: head }).then(
      r => r.status
    );
    assert.equal(half, 400);
    assert.deepEqual(
      fs.readdirSync(root).filter(name => name.startsWith("b2")),
      []
    );
  } finally {
    await close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test("指定旧附件目录的导入原件不能写进新目录", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yan-upload-root-"));
  const { post, upload, close } = await serveFiles(root);
  try {
    const record = { id: "restored", kind: "text", name: "原件.txt" };
    const refused = await upload({ files: path.join(root, "另一目录"), record }, Buffer.from("旧根"));
    assert.match(refused.error, /存储位置已变化/);
    assert.deepEqual(fs.readdirSync(root), []);
    assert.equal((await upload({ files: root, record }, Buffer.from("本根"))).id, record.id);
    assert.equal((await post("/api/files/get", { id: record.id })).record.data, "本根");
  } finally {
    await close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
// 一个只挂附件接口的小桥接：post 发 JSON，upload 照页面的 bridgeUpload 发「说明 + 原件」
async function serveFiles(root) {
  const { routes } = createFiles({ filesHome: () => root });
  const server = http.createServer((req, res) => routes[`POST ${req.url.split("?")[0]}`](req, res)).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const port = server.address().port,
    post = (route, body) => fetch(`http://127.0.0.1:${port}${route}`, { method: "POST", body: JSON.stringify(body) }).then(r => r.json()),
    upload = (head, body) => {
      const json = Buffer.from(JSON.stringify(head));
      return fetch(`http://127.0.0.1:${port}/api/files/put?head=${json.length}`, {
        method: "POST",
        body: Buffer.concat([json, body])
      }).then(r => r.json());
    };
  return { post, upload, port, close: () => new Promise(resolve => server.close(resolve)) };
}
