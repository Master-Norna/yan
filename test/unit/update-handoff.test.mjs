// 从安装路由走到执行器交接，只替掉 GitHub 回话和进程启动。不碰正在用的程序，也不真的退出。
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { runInNewContext } from "node:vm";

const entry = new URL("../../server/update.js", import.meta.url),
  source = fs.readFileSync(entry, "utf8"),
  require = createRequire(entry);

function load(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-handoff-")),
    initial = path.join(base, "存储"),
    program = path.join(base, "言"),
    runtime = path.join(base, "node.exe"),
    temp = path.join(base, "temp"),
    name = "yan-1.4.21-win-x64.zip",
    file = path.join(initial, "更新", name),
    stale = path.join(initial, "更新", "yan-1.4.19-win-x64.zip"),
    zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x01]),
    digest = createHash("sha256").update(zip).digest("hex"),
    asset = {
      name,
      state: "uploaded",
      browser_download_url: "https://github.com/yan-systems/yan/releases/download/v1.4.21/" + name,
      digest: "sha256:" + digest
    };
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  for (const dir of [program, temp, path.dirname(file)]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(runtime, "测试中的 Node 副本");
  fs.writeFileSync(file, zip);
  fs.writeFileSync(file + ".sha256", digest);
  const response = () =>
    Object.assign(new EventEmitter(), {
      writeHead(status) {
        this.status = status;
        this.headersSent = true;
      },
      end(body) {
        this.data = JSON.parse(body);
        this.writableEnded = this.writableFinished = true;
        this.emit("finish");
      }
    });
  const res = response();
  let root = initial,
    working = "",
    spawned = 0,
    exits = 0;
  const hooks = { release() {}, stage() {} };
  const module = { exports: {} };
  const mocks = new Map([
    [
      "node:fs",
      {
        ...fs,
        createReadStream(p, ...args) {
          if (path.basename(p) === "update.zip") hooks.stage();
          return fs.createReadStream(p, ...args);
        }
      }
    ],
    ["node:os", { tmpdir: () => temp }],
    [
      "node:child_process",
      {
        spawn() {
          spawned++;
          const child = Object.assign(new EventEmitter(), { unref() {} });
          queueMicrotask(() => child.emit("spawn"));
          return child;
        }
      }
    ],
    [
      "./web.js",
      {
        async fetchAllowedHostResponse(_url, _hosts, { signal }) {
          hooks.release();
          signal.throwIfAborted();
          return { response: new Response(JSON.stringify({ assets: [asset] })) };
        }
      }
    ]
  ]);
  runInNewContext("(function (require, module, __dirname) {\n" + source + "\n})", {
    Buffer,
    process: { platform: "win32", arch: "x64", execPath: runtime, pid: process.pid, exit: () => exits++ },
    setTimeout: callback => callback()
  })(name => mocks.get(name) || require(name), module, path.dirname(require.resolve("./update.js")));
  fs.writeFileSync(stale, zip);
  const past = new Date(Date.now() - 25 * 60 * 60 * 1000);
  fs.utimesSync(stale, past, past);
  const routes = module.exports.routes({
    version: "1.4.20",
    port: 0,
    storeRoot: () => root,
    busy: () => working,
    findProgramDir: () => program
  });
  return {
    temp,
    res,
    response,
    hooks,
    busy: () => (working = "有对话正在作答，等答完再更新"),
    move: () => (root = path.join(base, "另一个存储")),
    close() {
      res.destroyed = true;
      res.emit("close");
    },
    spawned: () => spawned,
    exits: () => exits,
    install: (reply = res) => routes.routes["POST /api/update/install"](Readable.from([Buffer.from('{"version":"1.4.21"}')]), reply)
  };
}

test("桥接启动时收掉过期的旧版下载包", async t => {
  const f = load(t);
  const stale = path.join(path.dirname(f.temp), "存储", "更新", "yan-1.4.19-win-x64.zip");
  assert.equal(fs.existsSync(stale), false);
});

test("更新查发布信息时有新的答开始，不启动执行器、不退出", async t => {
  const f = load(t);
  f.hooks.release = f.busy;
  await f.install();
  assert.equal(f.res.status, 400);
  assert.match(f.res.data.error, /有对话正在作答/);
  assert.equal(f.spawned(), 0);
  assert.equal(f.exits(), 0);
});

test("更新正在核对暂存包时换根，交接前停下并收回临时目录", async t => {
  const f = load(t);
  f.hooks.stage = f.move;
  await f.install();
  assert.equal(f.res.status, 400);
  assert.match(f.res.data.error, /存储位置已变化/);
  assert.equal(f.spawned(), 0);
  assert.equal(f.exits(), 0);
  assert.deepEqual(fs.readdirSync(f.temp), []);
});

test("安装请求断开不能退回已记摘要后继续启动", async t => {
  const f = load(t);
  f.hooks.release = f.close;
  await f.install();
  assert.equal(f.spawned(), 0);
  assert.equal(f.exits(), 0);
});

test("没换根、没有作业、请求仍在：真离线时照旧走已记摘要", async t => {
  const f = load(t);
  f.hooks.release = () => {
    throw Error("离线");
  };
  await f.install();
  assert.equal(f.res.status, 200);
  assert.equal(f.res.data.ok, true);
  assert.equal(f.spawned(), 1);
  assert.equal(f.exits(), 1);
});

test("同时安装只启动一个执行器", async t => {
  const f = load(t);
  const other = f.response();
  let second;
  f.hooks.release = () => {
    f.hooks.release = () => {};
    second = f.install(other);
  };
  await f.install();
  await second;
  assert.equal(f.res.status, 200);
  assert.equal(other.status, 400);
  assert.match(other.data.error, /正在安装更新/);
  assert.equal(f.spawned(), 1);
  assert.equal(f.exits(), 1);
  const third = f.response();
  await f.install(third);
  assert.equal(third.status, 400);
  assert.equal(f.spawned(), 1);
});

test("尚未启动执行器的安装失败后可以重试", async t => {
  const f = load(t);
  f.hooks.stage = () => {
    throw Error("暂存失败");
  };
  await f.install();
  assert.equal(f.res.status, 400);
  assert.equal(f.spawned(), 0);
  f.hooks.stage = () => {};
  const retry = f.response();
  await f.install(retry);
  assert.equal(retry.status, 200);
  assert.equal(f.spawned(), 1);
});
