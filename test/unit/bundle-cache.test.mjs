// 拼接结果的缓存：版本戳没变时不重读源文件，304 命中才不必为一份没变的脚本再读 2 MB。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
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

// 任一段改过（修改时间变了）就重建：在临时根里复制一份 build.js 与小文件测，不动真实源码的 mtime。
// mtime 是仓库外的共享可变状态：同时开着的言会把它当成源码更新，构建戳与 /support.js 的 ETag 都跟着变
function fixture(t, sources) {
  const root = mkdtempSync(path.join(tmpdir(), "yan-bundle-cache-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "prompts"));
  mkdirSync(path.join(root, "server"));
  copyFileSync(new URL("../../server/build.js", import.meta.url), path.join(root, "server/build.js"));
  for (const [file, text] of Object.entries(sources)) {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  // 副本是另一个模块实例，缓存也归它自己：断言对它，别碰仓库里那份
  return { root, build: require(path.join(root, "server/build.js")) };
}

test("任一段改过（修改时间变了）就重建，不碰真实源码", t => {
  const { root, build: copy } = fixture(t, { "src/00-i18n.js": "let text = '一';\n", "src/10-next.js": "let more = '二';\n" }),
    file = path.join(root, "src/00-i18n.js"),
    realFile = path.join(ROOT, "src/00-i18n.js"),
    realMtime = fs.statSync(realFile).mtimeMs,
    first = copy.bundleScript();
  assert.match(first.text, /一/);
  const stat = fs.statSync(file);
  fs.utimesSync(file, stat.atime, new Date(stat.mtimeMs + 2000));
  try {
    assert.notEqual(copy.bundleScript().stamp, first.stamp, "修改时间变了，版本戳应跟着变");
    assert.notEqual(copy.bundleScript(), first);
  } finally {
    fs.utimesSync(file, stat.atime, stat.mtime);
  }
  // 恢复后的修改时间未必精确到毫秒，正文仍应与最初那份一致
  assert.equal(copy.bundleScript().text, first.text);
  assert.equal(fs.statSync(realFile).mtimeMs, realMtime, "跑完不该动真实源码的修改时间");
});
