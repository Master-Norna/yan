import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const acquireRoot = createRequire(import.meta.url)("../../server/root-lock.js");
const { physicalPath } = createRequire(import.meta.url)("../../server/work/paths.js");

test("同一根不能重复认领，其他根不受影响，释放后可重新认领", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yan-root-lock-"));
  try {
    const release = acquireRoot(root);
    assert.throws(() => acquireRoot(root), /存储位置已有桥接在使用/);
    acquireRoot(path.join(root, "other"))();
    release();
    acquireRoot(root)();
    assert.deepEqual(fs.readdirSync(acquireRoot.lockDir(root)), []);
  } finally {
    fs.rmSync(acquireRoot.lockDir(root), { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("同一物理根的不同目录别名认作同一把锁，相邻同前缀目录不误挡", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-root-alias-")),
    real = path.join(base, "real"),
    link = path.join(base, "link"),
    near = `${real}-other`;
  fs.mkdirSync(real);
  fs.symlinkSync(real, link, process.platform === "win32" ? "junction" : "dir");
  fs.mkdirSync(near);
  try {
    // 真实路径解析：链接指到的就是同一处
    assert.equal(physicalPath(link), physicalPath(real));
    assert.equal(acquireRoot.lockDir(link), acquireRoot.lockDir(real));
    const release = acquireRoot(real);
    assert.throws(() => acquireRoot(link), /存储位置已有桥接在使用/);
    // 只是名字前缀相同，不是同一处
    acquireRoot(near)();
    release();
  } finally {
    for (const dir of [real, near]) fs.rmSync(acquireRoot.lockDir(dir), { recursive: true, force: true });
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("仅清理确定已退出进程的独立标记", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yan-root-lock-"));
  const dir = acquireRoot.lockDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const marker = "12345-00000000-0000-0000-0000-000000000000";
  fs.writeFileSync(path.join(dir, marker), "");
  t.mock.method(process, "kill", () => {
    throw Object.assign(Error("gone"), { code: "ESRCH" });
  });
  try {
    acquireRoot(root)();
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});
