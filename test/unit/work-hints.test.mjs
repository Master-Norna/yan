// 文件工具出错时给的线索与替模型圆过的几处：路径不对时同名的在哪、old 对不上时文件里最像的一段、
// 搜索的 path 给的是文件就搜这一件、正则写不成按字面搜
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { Readable } from "node:stream";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const createWork = require("../../server/work/index.js");
const { nearestPassage } = require("../../server/work/text.js");

const root = path.resolve("test/.tmp/work-hints");
rmSync(root, { recursive: true, force: true });
mkdirSync(path.join(root, "src/pkg"), { recursive: true });
writeFileSync(
  path.join(root, "src/pkg/raft.py"),
  "def a():\n    x = 1\n    return x\n\ndef on_vote(self, term):\n    self.bump(term)\n    if self.term != term:\n        return -1\n    return 0\n"
);
writeFileSync(path.join(root, "src/app.js"), "fetch(url(base));\nconst y = 2;\n");
after(() => rmSync(root, { recursive: true, force: true }));
const work = createWork({ archiveHome: () => root, workHome: () => root, toolEnv: env => env });
async function call(route, body) {
  const req = Readable.from([Buffer.from(JSON.stringify({ workdir: root, ...body }))]);
  let status = 0,
    text = "";
  const res = {
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    on() {},
    writeHead(code) {
      status = code;
      this.headersSent = true;
    },
    end(chunk) {
      text = String(chunk || "");
      this.writableEnded = true;
    }
  };
  await work.routes[`POST /api/work/${route}`](req, res);
  return { status, data: JSON.parse(text || "{}") };
}

test("读一件不存在的：说同名的在哪", async () => {
  const { status, data } = await call("read", { path: "pkg/raft.py" });
  assert.equal(status, 400);
  assert.match(data.error, /文件不存在：pkg\/raft\.py；同名的在：src[\/]pkg[\/]raft\.py/);
});
test("没有同名的：列出还在的最近一层", async () => {
  const { data } = await call("read", { path: "src/nope/x.py" });
  assert.match(data.error, /src\/ 下有：app\.js、pkg\//);
});
test("搜索的 path 给的是文件：就搜这一件", async () => {
  const { status, data } = await call("search", { path: "src/pkg/raft.py", query: "return" });
  assert.equal(status, 200);
  assert.equal(data.matches.length, 3);
});
test("正则写不成：按字面搜，并说一声", async () => {
  const { data } = await call("search", { query: "url(" });
  assert.match(data.note, /正则无效/);
  assert.equal(data.matches.length, 1);
});
test("edit 的 old 对不上：附上文件里最像的那一段", async () => {
  const { status, data } = await call("edit", {
    path: "src/pkg/raft.py",
    old: "def on_vote(self, term):\n    self.bump(term)\n    if self.term != term:\n        return\n",
    new: "x"
  });
  assert.equal(status, 400);
  assert.match(data.error, /最像的一段/);
  assert.match(data.error, /8│        return -1/);
});
test("edit 的 long old 对不上：只给差异附近的真实行，按原文重试仍保留 CRLF", async () => {
  const pathName = "long-edit.txt",
    file = path.join(root, pathName),
    lines = Array.from({ length: 92 }, (_, i) => `unchanged line ${i + 1}`),
    wrong = [...lines];
  lines[70] = "  present value";
  wrong[70] = "  stale value";
  const source = lines.join("\r\n");
  writeFileSync(file, source);
  const rejected = await call("edit", { path: pathName, old: wrong.join("\n"), new: "不该写进去" });
  assert.equal(rejected.status, 400);
  assert.match(rejected.data.error, /71│  present value/);
  assert.doesNotMatch(rejected.data.error, /unchanged line 1\b/);
  assert.equal(rejected.data.error.split("\n").length, 6);
  assert.equal(readFileSync(file, "utf8"), source);
  const retry = await call("edit", {
    path: pathName,
    old: "  present value\nunchanged line 72",
    new: "  edited value\nunchanged line 72"
  });
  assert.equal(retry.status, 200);
  assert.equal(readFileSync(file, "utf8"), source.replace("present value", "edited value"));
});
test("nearestPassage：太长的行不回截断片段", () => {
  const old = "an exact anchor\nstale value\nanother anchor";
  const source = `an exact anchor\n${"x".repeat(2000)}\nanother anchor`;
  assert.equal(nearestPassage(source, old), "");
});
test("nearestPassage：只对上一行短行的不算像", () => {
  assert.equal(nearestPassage("a\nelse:\nb\n", "if x:\n    y\nelse:\n    z"), "");
  assert.match(nearestPassage("one\ntwo three four\nfive\n", "two three four"), /2│two three four/);
});
test("nearestPassage：满文件重复行也不退化（同步运算，慢了卡住整个桥接）", () => {
  const source = Array(200000).fill("  },").join("\n"),
    started = Date.now();
  assert.equal(nearestPassage(source, "nothing here to match\nanother line here\n"), "");
  // 逐次复制数组时这一档要一分多钟；线性只要几十毫秒，这里留足余量
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
});
test("nearestPassage：old 的每一行都撞在满文件重复的长行上，也不退化", () => {
  // 真实的一档：生成出来的文件，二十万行同一句（每行都够长，会去投票）；old 是一千行同样的句子，
  // 以前要投两亿票，桥接（单线程）卡上几秒，所有对话一起停
  const source = Array(200000).fill("    return self.ok(value)").join("\n"),
    old = Array(1000).fill("    return self.ok(value)").join("\n"),
    started = Date.now();
  assert.equal(nearestPassage(source, old), "");
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
});
test("write_file：没读过的已存在文件先拦下，原件不动", async () => {
  writeFileSync(path.join(root, "kept.txt"), "原样");
  const { status, data } = await call("write", { path: "kept.txt", content: "覆盖", unseen: true });
  assert.equal(status, 400);
  assert.match(data.error, /已存在（6 字节）/);
  assert.equal(readFileSync(path.join(root, "kept.txt"), "utf8"), "原样");
});
test("搜索跳过的照实说：超过 2 MB 的、二进制的都记个数", async () => {
  writeFileSync(path.join(root, "big.txt"), `unique-needle${"x".repeat(2 * 1024 * 1024)}`);
  writeFileSync(path.join(root, "bin.dat"), Buffer.from([0, 1, 2, 3]));
  const { data } = await call("search", { query: "unique-needle" });
  assert.equal(data.large, 1);
  assert.equal(data.binary, 1);
  assert.equal(data.matches.length, 0);
});
