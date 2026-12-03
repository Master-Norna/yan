import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { writeAtomic } = require("../../server/http.js");
const clean = dir => {
  for (const name of fs.readdirSync(dir)) fs.rmSync(path.join(dir, name), { force: true });
  fs.rmdirSync(dir);
};

test("配置文件被短暂占用后仍能原子替换", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-atomic-"));
  const file = path.join(dir, "配置.json");
  const rename = fs.renameSync;
  try {
    fs.writeFileSync(file, "old");
    let attempts = 0;
    fs.renameSync = (...args) => {
      if (attempts++ === 0) throw Object.assign(Error("temporarily busy"), { code: "EBUSY" });
      return rename(...args);
    };
    writeAtomic(file, "new");
    assert.equal(fs.readFileSync(file, "utf8"), "new");
    assert.equal(attempts, 2);
    assert.deepEqual(fs.readdirSync(dir), ["配置.json"]);
  } finally {
    fs.renameSync = rename;
    clean(dir);
  }
});

test("持续占用时正本保留，临时文件清掉，错误仍交回", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-atomic-"));
  const file = path.join(dir, "配置.json");
  const rename = fs.renameSync;
  try {
    fs.writeFileSync(file, "old");
    fs.renameSync = () => {
      throw Object.assign(Error("still busy"), { code: "EBUSY" });
    };
    assert.throws(() => writeAtomic(file, "new"), { code: "EBUSY" });
    assert.equal(fs.readFileSync(file, "utf8"), "old");
    assert.deepEqual(fs.readdirSync(dir), ["配置.json"]);
  } finally {
    fs.renameSync = rename;
    clean(dir);
  }
});

// 配置、配置快照、登录凭证里是明文 Key：权限要在写的时候就带上。事后补一次 chmod 不成——
// 改名换上来的临时文件带着自己的权限，旧那份的 0600 不会跟过去
test("带秘密的落盘按给定权限创建，覆盖旧的一份也仍是它", t => {
  if (process.platform === "win32") return t.skip("Windows 没有 POSIX 权限位，靠的是账户隔离");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-atomic-")),
    file = path.join(dir, "配置.json"),
    umask = process.umask(0o022);
  const mode = () => fs.statSync(file).mode & 0o777;
  try {
    writeAtomic(file, "one", false, 0o600);
    assert.equal(mode(), 0o600);
    fs.chmodSync(file, 0o644);
    writeAtomic(file, "two", false, 0o600);
    assert.equal(mode(), 0o600);
    assert.equal(fs.readFileSync(file, "utf8"), "two");
  } finally {
    process.umask(umask);
    clean(dir);
  }
});

test("关键提交先刷临时文件，刷盘失败不替换正本", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-atomic-")),
    file = path.join(dir, "配置.json"),
    write = fs.writeFileSync;
  try {
    fs.writeFileSync(file, "old");
    fs.writeFileSync = (name, data, options) => {
      assert.equal(options.flush, true);
      write(name, data, options);
      throw Object.assign(Error("flush failed"), { code: "EIO" });
    };
    assert.throws(() => writeAtomic(file, "new", true), { code: "EIO" });
    assert.equal(fs.readFileSync(file, "utf8"), "old");
    assert.deepEqual(fs.readdirSync(dir), ["配置.json"]);
  } finally {
    fs.writeFileSync = write;
    clean(dir);
  }
});
