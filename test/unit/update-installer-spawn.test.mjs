// 更新执行器起不来时不能照「正在退出并安装」收场：`spawn` 的失败不抛，是在下一次事件循环里发一个 'error'，
// 之后路由早按「装好了」回了话、400 毫秒后静默退出——版本没变，也没有执行器去回滚。
// 这里只测那两处接线（spawnDetached 与 launchInstaller 的清理），路由那一层由 jsonRoute 照常兜成 400。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { launchInstaller, spawnDetached } = createRequire(import.meta.url)("../../server/update.js");

// 执行器那一批临时目录：起得来就留给它自己（跑完留 finished 记号，下次启动收）；起不来就该当场收掉
const installerDirs = () =>
  fs
    .readdirSync(os.tmpdir())
    .filter(name => name.startsWith("yan-update-"))
    .sort();

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const params = (dir, extra = {}) => ({
  programDir: path.join(dir, "言"),
  zip: path.join(dir, "没有这个包.zip"),
  version: "1.4.18",
  target: "win-x64",
  log: path.join(dir, "更新日志.txt"),
  port: 1,
  ...extra
});

test("spawn 报的异步错被接住：抛出那一枚 error，不给 uncaughtException", async () => {
  const dir = tempDir("yan-spawn-missing-");
  try {
    // 不存在的可执行文件：spawn 当场返回，错误在下一次事件循环里以 ENOENT 发出
    await assert.rejects(
      spawnDetached(path.join(dir, "没有这个可执行文件.exe"), [], { stdio: "ignore" }),
      error => error.code === "ENOENT"
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("spawn 起来的照旧返回子进程", async () => {
  const child = await spawnDetached(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], { stdio: "ignore" });
  try {
    assert.ok(child.pid > 0);
    assert.equal(child.exitCode, null);
  } finally {
    child.kill();
  }
});

test("执行器起不来：报「更新执行器起不来」，临时目录收掉、不留在 temp 里", async () => {
  const dir = tempDir("yan-spawn-bad-");
  try {
    // 拷得过去、却起不来：这份「node」不是可执行文件（Windows 上是 spawn 当场报 UNKNOWN，
    // 与 ENOENT 一样都落在同一处 catch 里）
    const bogus = path.join(dir, "假的 node.exe");
    fs.writeFileSync(bogus, "这不是可执行文件");
    const before = installerDirs();
    await assert.rejects(launchInstaller(params(dir), { runtime: bogus }), /更新执行器起不来/);
    assert.deepEqual(installerDirs(), before, "起不来时那一份临时目录（含 Node 副本）当场收掉");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("那份 Node 副本就拷不过去时也不留临时目录", async () => {
  const dir = tempDir("yan-spawn-copy-");
  try {
    const before = installerDirs();
    await assert.rejects(launchInstaller(params(dir), { runtime: path.join(dir, "并没有这一份", "node.exe") }), /更新执行器起不来/);
    assert.deepEqual(installerDirs(), before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
