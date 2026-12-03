// 拼接结果的缓存：版本戳没变时不重读源文件，304 命中才不必为一份没变的脚本再读 2 MB。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const build = require("../../server/build.js");

test("脚本拼接按版本戳缓存：没改动时不再读源文件", () => {
  const first = build.bundleScript();
  assert.ok(first.text.length > 0);
  const original = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = (...args) => {
    reads += 1;
    return original(...args);
  };
  try {
    const second = build.bundleScript();
    assert.equal(reads, 0, "stamp 没变，不应再读源文件");
    assert.equal(second, first);
  } finally {
    fs.readFileSync = original;
  }
});

test("样式拼接按版本戳缓存：没改动时不再读源文件", () => {
  const first = build.bundleStyles();
  assert.ok(first.text.length > 0);
  const original = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = (...args) => {
    reads += 1;
    return original(...args);
  };
  try {
    const second = build.bundleStyles();
    assert.equal(reads, 0, "stamp 没变，不应再读源文件");
    assert.equal(second, first);
  } finally {
    fs.readFileSync = original;
  }
  assert.equal(build.styleStamp(), first.stamp);
});

test("任一段改过（修改时间变了）就重建", () => {
  const file = path.join(ROOT, "src/00-i18n.js");
  const first = build.bundleScript();
  const stat = fs.statSync(file);
  fs.utimesSync(file, stat.atime, new Date(stat.mtimeMs + 2000));
  try {
    assert.notEqual(build.bundleScript(), first);
  } finally {
    fs.utimesSync(file, stat.atime, stat.mtime);
  }
  // 恢复后的修改时间未必精确到毫秒，正文仍应与最初那份一致
  assert.equal(build.bundleScript().text, first.text);
});
