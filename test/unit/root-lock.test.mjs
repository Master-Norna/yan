import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const acquireRoot = createRequire(import.meta.url)("../../server/root-lock.js");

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
