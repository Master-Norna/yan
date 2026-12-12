// 允许末尾空格的文件系统上（macOS、Linux），「report 」与「report」可以是两件——一件文件、一件夹。
// 删除按原名寻址，并核对确认框当时的那一类；裁掉空格或按错认的类型删，会落到另一整个目录上。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const createWork = require("../../server/work/index.js");

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-space-")),
    root = path.join(base, "卷宗");
  fs.mkdirSync(root, { recursive: true });
  const work = createWork({
    archiveHome: () => root,
    workHome: () => root,
    storeRoot: () => path.join(base, "存储"),
    toolEnv: env => env
  });
  const send = async (body, urlPath = "POST /api/archive/remove") => {
    const req = Readable.from([Buffer.from(JSON.stringify({ workdir: root, root, ...body }))]);
    let status = 0,
      text = "";
    const res = {
      headersSent: false,
      writableEnded: false,
      destroyed: false,
      on() {},
      once() {},
      setHeader() {},
      writeHead(code) {
        status = code;
        this.headersSent = true;
      },
      end(chunk) {
        text = String(chunk || "");
        this.writableEnded = true;
      }
    };
    await work.routes[urlPath](req, res);
    return { status, data: JSON.parse(text || "{}") };
  };
  return { base, root, send };
}

test("删除按原名寻址：尾空格文件不会被当成同名的夹递归删掉", async () => {
  const { base, root, send } = setup(),
    file = path.join(root, "report "),
    dir = path.join(root, "report");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "keep.txt"), "别动");
  // 这个平台上建不出尾空格文件：用处理器桩把 report␠ 当文件、report 当夹
  const stat = fs.promises.stat,
    unlink = fs.promises.unlink,
    rm = fs.promises.rm,
    calls = [];
  fs.promises.stat = async (target, ...rest) =>
    String(target) === file ? { isFile: () => true, isDirectory: () => false, mode: 0o644, size: 1, mtimeMs: 0 } : stat(target, ...rest);
  fs.promises.unlink = async target => {
    calls.push(["unlink", String(target)]);
  };
  fs.promises.rm = async (target, options) => {
    calls.push(["rm", String(target), !!options?.recursive]);
  };
  try {
    const { status, data } = await send({ path: "report ", kind: "file" });
    assert.equal(status, 200, data.error);
    assert.deepEqual(calls, [["unlink", file]], "删的是 report␠ 这件文件，不是 report 那个夹");
    assert.equal(fs.readFileSync(path.join(dir, "keep.txt"), "utf8"), "别动", "未选中的目录及子件完整");
  } finally {
    fs.promises.stat = stat;
    fs.promises.unlink = unlink;
    fs.promises.rm = rm;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("确认的是文件、此刻成了夹：中止，不递归删", async () => {
  const { base, root, send } = setup(),
    dir = path.join(root, "report");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "keep.txt"), "别动");
  const rm = fs.promises.rm,
    calls = [];
  fs.promises.rm = async (target, options) => {
    calls.push(["rm", String(target), !!options?.recursive]);
  };
  try {
    const { status, data } = await send({ path: "report", kind: "file" });
    assert.equal(status, 400);
    assert.match(data.error, /不是文件/);
    assert.deepEqual(calls, []);
    assert.equal(fs.readFileSync(path.join(dir, "keep.txt"), "utf8"), "别动");
  } finally {
    fs.promises.rm = rm;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("确认的是夹、此刻成了文件：中止，不删这一件", async () => {
  const { base, root, send } = setup(),
    file = path.join(root, "report");
  fs.writeFileSync(file, "原文件");
  const unlink = fs.promises.unlink,
    calls = [];
  fs.promises.unlink = async target => {
    calls.push(["unlink", String(target)]);
  };
  try {
    const { status, data } = await send({ path: "report", kind: "dir" });
    assert.equal(status, 400);
    assert.match(data.error, /不是文件夹/);
    assert.deepEqual(calls, []);
    assert.equal(fs.readFileSync(file, "utf8"), "原文件");
  } finally {
    fs.promises.unlink = unlink;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("不传 kind 照旧按实际类型删：文件与夹都删得掉", async () => {
  const { base, root, send } = setup();
  fs.writeFileSync(path.join(root, "a.txt"), "一");
  fs.mkdirSync(path.join(root, "sub"));
  fs.writeFileSync(path.join(root, "sub", "b.txt"), "二");
  try {
    assert.equal((await send({ path: "a.txt" })).status, 200);
    assert.equal(fs.existsSync(path.join(root, "a.txt")), false);
    assert.equal((await send({ path: "sub", kind: "dir" })).status, 200);
    assert.equal(fs.existsSync(path.join(root, "sub")), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
