// 言 · 同一存储根只由一个本机桥接持有。每次启动有独立标记，清理死进程不可能删到后来者的标记。
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { physicalPath } = require("./work/paths.js");

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== "ESRCH";
  }
}

// 标记不放存储根里：免得被换根的非空检查、整份备份与迁移带走；按根路径取一个固定的临时目录。
// 键用真实路径（现存祖先的链接、目录联接都算进去）：同一处换一种写法启动，锁要落在同一把上
function lockDir(root) {
  let actual = path.resolve(root);
  try {
    actual = physicalPath(root);
  } catch {}
  const key = createHash("sha1")
    .update(process.platform === "win32" ? actual.toLowerCase() : actual)
    .digest("hex")
    .slice(0, 20);
  return path.join(os.tmpdir(), "yan-root-locks", key);
}

function acquireRoot(root) {
  const dir = lockDir(root);
  fs.mkdirSync(dir, { recursive: true });
  const name = `${process.pid}-${randomUUID()}`,
    file = path.join(dir, name);
  fs.writeFileSync(file, "", { flag: "wx" });
  const release = () => {
    try {
      fs.rmSync(file, { force: true });
    } catch {}
  };
  try {
    // 先登记再查：同时争用时可以都拒绝，但不能都成功。标记的名字不会复用。
    for (const entry of fs.readdirSync(dir)) {
      if (entry === name) continue;
      const match = /^(\d+)-[0-9a-f-]{36}$/.exec(entry);
      if (!match) continue;
      if (alive(Number(match[1])))
        throw Error(
          `存储位置已有桥接在使用：${root}（PID ${match[1]}）。请先退出旧桥接。\nStorage location is already in use. Quit the other bridge first.`
        );
      fs.rmSync(path.join(dir, entry), { force: true });
    }
    return release;
  } catch (error) {
    release();
    throw error;
  }
}
module.exports = acquireRoot;
acquireRoot.lockDir = lockDir;
