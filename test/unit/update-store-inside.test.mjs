// 便携版更新：存储根落在程序目录里时不自动替换（docs/start.md 的约定）。
// 包含判定按平台语义与真实祖先：Windows 大小写不同是同一处，目录联接指回去也算在内；
// 相邻的同前缀目录（言2 与 言）不误挡。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const update = require("../../server/update.js");
const win = process.platform === "win32";

async function install(routes, body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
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
  await routes.routes["POST /api/update/install"](req, res);
  return { status, data: JSON.parse(text || "{}") };
}
// 一棵虚拟安装树：便携包认得的那几件都在，执行器不必真的起
function programTree(base, ...rel) {
  const dir = path.join(base, ...rel);
  fs.mkdirSync(path.join(dir, "node"), { recursive: true });
  fs.writeFileSync(path.join(dir, "node", "node.exe"), "");
  fs.writeFileSync(path.join(dir, "言.exe"), "");
  fs.writeFileSync(path.join(dir, "server.js"), "");
  fs.writeFileSync(path.join(dir, "package.json"), '{"version":"1.4.19"}');
  return dir;
}

test("包含判定：Windows 大小写不同是同一处，同前缀的兄弟目录不算", { skip: !win && "大小写不敏感只在 Windows 上" }, () => {
  assert.equal(update.inside("C:\\Apps\\言\\.yan", "C:\\Apps\\言"), true);
  assert.equal(update.inside("C:\\apps\\言\\.yan", "C:\\Apps\\言"), true);
  assert.equal(update.inside("C:\\Apps\\言", "C:\\Apps\\言"), true);
  assert.equal(update.inside("C:\\Apps\\言2\\.yan", "C:\\Apps\\言"), false);
  assert.equal(update.inside("C:\\Apps\\言", "C:\\Apps\\言\\.yan"), false, "方向不能反");
});

test("包含判定：POSIX 大小写不同是两处", { skip: win && "POSIX 语义只在非 Windows 上" }, () => {
  assert.equal(update.inside("/Applications/言/.yan", "/Applications/言"), true);
  assert.equal(update.inside("/Applications/yan/.yan", "/Applications/言"), false);
  assert.equal(update.inside("/Applications/言2/.yan", "/Applications/言"), false);
});

test("存储根拼写与程序目录只差大小写：不自动替换，不进入执行器", { skip: !win && "大小写不敏感只在 Windows 上" }, async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-inside-"));
  try {
    const program = programTree(base, "Apps", "言"),
      store = path.join(base, "apps", "言", ".yan");
    fs.mkdirSync(store, { recursive: true });
    const routes = update.routes({
      version: "1.4.19",
      port: 0,
      storeRoot: () => store,
      busy: () => "",
      findProgramDir: () => program
    });
    const { status, data } = await install(routes, { version: "1.4.20" });
    assert.equal(status, 400);
    assert.match(data.error, /存储位置在程序目录里/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("相邻的同前缀目录：不误挡，照常走到下载检查", { skip: !win && "大小写不敏感只在 Windows 上" }, async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-inside-"));
  try {
    const program = programTree(base, "Apps", "言"),
      store = path.join(base, "Apps", "言2", ".yan");
    fs.mkdirSync(store, { recursive: true });
    const routes = update.routes({
      version: "1.4.19",
      port: 0,
      storeRoot: () => store,
      busy: () => "",
      findProgramDir: () => program
    });
    const { status, data } = await install(routes, { version: "1.4.20" });
    assert.equal(status, 400);
    assert.match(data.error, /更新包还没下载好/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("经目录联接指回程序目录的存储根：认作在内", { skip: !win && "只验 Windows 的目录联接" }, async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-inside-"));
  try {
    const program = programTree(base, "Apps", "言"),
      alias = path.join(base, "别处", "言");
    fs.mkdirSync(path.dirname(alias), { recursive: true });
    fs.symlinkSync(program, alias, "junction");
    const routes = update.routes({
      version: "1.4.19",
      port: 0,
      storeRoot: () => path.join(alias, ".yan"),
      busy: () => "",
      findProgramDir: () => program
    });
    const { status, data } = await install(routes, { version: "1.4.20" });
    assert.equal(status, 400);
    assert.match(data.error, /存储位置在程序目录里/);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
