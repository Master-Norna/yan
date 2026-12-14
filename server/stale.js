"use strict";
const fs = require("node:fs");
const path = require("node:path");

// 桥接自己的代码（server.js、server/）在启动之后又改过没有：页面据此提醒「要重启」。
// 这一项只是提示，不是判断能不能干活，所以读不出的目录与文件一律跳过——
// 程序目录里 git checkout、编辑器保存、模型跑指令都可能让 readdir 拿到的名字与随后的 stat 对不上，
// 一次瞬时错误不该让 /api/bootstrap 整个 500、连 version 与 store 都拿不到。
function bridgeStale({ file, dir, startedAt, exclude = [] }) {
  const skip = new Set(exclude);
  return [...(file ? [file] : []), ...collect(dir)].some(target => !skip.has(target) && touched(target, startedAt));
}

function collect(dir) {
  if (!dir) return [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return []; // 读不出的这一棵跳过
  }
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...collect(full));
    else files.push(full);
  }
  return files;
}

function touched(file, startedAt) {
  try {
    return fs.statSync(file).mtimeMs > startedAt;
  } catch {
    return false; // stat 不到的当作没改过
  }
}

module.exports = { bridgeStale };
